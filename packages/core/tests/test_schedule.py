from datetime import datetime, timedelta, timezone

import pytest
from agentic_odi_core.schedule import (
    _parse_field,
    compute_next_run,
    is_due,
    validate_schedule_expression,
)


def _utc(year: int, month: int, day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(year, month, day, hour, minute, tzinfo=timezone.utc)


@pytest.mark.parametrize(
    "expression,now,expected",
    [
        ("@daily", _utc(2026, 11, 13, 10, 0), _utc(2026, 11, 14, 0, 0)),
        (
            "*/15 * * * *",
            _utc(2026, 11, 13, 10, 0),
            _utc(2026, 11, 13, 10, 15),
        ),
        (
            "0 9 * * 1",
            _utc(2026, 11, 13, 10, 0),
            _utc(2026, 11, 16, 9, 0),
        ),
    ],
)
def test_compute_next_run(expression, now, expected):
    result = compute_next_run(expression, now=now)
    assert result == expected
    assert result.tzinfo is not None


def test_compute_next_run_utc():
    now = _utc(2026, 11, 13, 10, 0)
    result = compute_next_run("@daily", now=now)
    assert result.tzinfo == timezone.utc
    assert result == _utc(2026, 11, 14, 0, 0)


def test_validate_schedule_expression_accepts_valid():
    validate_schedule_expression("@daily")
    validate_schedule_expression("*/15 * * * *")
    validate_schedule_expression("0 0 1 1 *")


def test_validate_schedule_expression_rejects_invalid():
    with pytest.raises(ValueError):
        validate_schedule_expression("not a cron expression")
    with pytest.raises(ValueError):
        validate_schedule_expression("* * *")
    with pytest.raises(ValueError):
        validate_schedule_expression("25 25 * * *")


@pytest.mark.parametrize(
    "expression,expected",
    [
        ("20260601", _utc(2026, 6, 1, 0)),
        ("20260601T100000", _utc(2026, 6, 1, 10)),
        ("2026-06-01T10:00:00+02", _utc(2026, 6, 1, 8)),
    ],
    ids=["basic-date", "basic-timestamp", "hour-only-offset"],
)
def test_iso_forms_311_accepts_parse_the_same_on_every_python(expression, expected):
    # `fromisoformat` only accepts these from 3.11; the schedule fixture is
    # generated on one interpreter and replayed against a sidecar on another.
    assert compute_next_run(expression, now=_utc(2026, 1, 1, 0)) == expected


def test_a_past_iso_timestamp_names_the_real_problem():
    now = _utc(2026, 1, 1, 0)

    with pytest.raises(ValueError, match="in the past"):
        compute_next_run("2020-01-01T00:00:00+00:00", now=now)


def test_an_invalid_iso_timestamp_is_not_misreported_as_cron():
    now = _utc(2026, 1, 1, 0)

    with pytest.raises(ValueError, match="ISO-8601"):
        compute_next_run("2026-13-45T99:99:99", now=now)
    with pytest.raises(ValueError, match="ISO-8601"):
        compute_next_run("2026-13-45", now=now)


def test_future_iso_timestamps_still_return_the_instant():
    now = _utc(2026, 1, 1, 0)

    assert compute_next_run("2026-06-01T10:00:00Z", now=now) == _utc(2026, 6, 1, 10)
    assert compute_next_run("2026-06-01", now=now) == _utc(2026, 6, 1, 0)


@pytest.mark.parametrize(
    "expression",
    ["+999999999999d", "+500000000d500000000d", "+10000000d"],
    ids=["huge-component", "component-sum", "datetime-overflow"],
)
def test_overflowing_relative_schedule_is_a_value_error(expression):
    now = _utc(2026, 11, 13, 10, 0)
    with pytest.raises(ValueError, match="out of range"):
        compute_next_run(expression, now=now)


def test_overflowing_relative_schedule_fails_validation_as_value_error():
    with pytest.raises(ValueError, match="out of range"):
        validate_schedule_expression("+999999999999d")


def test_overflowing_relative_schedule_is_not_due_rather_than_a_crash():
    now = _utc(2026, 11, 13, 10, 0)
    assert is_due("+999999999999d", last_run=now, now=now) is False


def test_reasonable_and_large_but_valid_relative_schedules_still_compute():
    now = _utc(2026, 11, 13, 10, 0)
    assert compute_next_run("+2h", now=now) == _utc(2026, 11, 13, 12, 0)
    assert compute_next_run("+10000000000s", now=now).year > now.year


def test_single_value_with_step_expands_to_field_maximum():
    # Standard cron: N/step is a stride from N to the field maximum.
    assert _parse_field("5/15", 0, 59) == {5, 20, 35, 50}
    assert _parse_field("2/3", 1, 31) == {2, 5, 8, 11, 14, 17, 20, 23, 26, 29}


def test_single_value_without_step_stays_a_singleton():
    assert _parse_field("5", 0, 59) == {5}
    assert _parse_field("*/15", 0, 59) == {0, 15, 30, 45}
    assert _parse_field("5-50/15", 0, 59) == {5, 20, 35, 50}


def test_single_value_step_keeps_quarter_hourly_cadence():
    start = _utc(2026, 11, 13, 10, 0)
    first = compute_next_run("5/15 * * * *", now=start)
    second = compute_next_run("5/15 * * * *", now=first)
    third = compute_next_run("5/15 * * * *", now=second)
    assert (first, second, third) == (
        _utc(2026, 11, 13, 10, 5),
        _utc(2026, 11, 13, 10, 20),
        _utc(2026, 11, 13, 10, 35),
    )


def test_is_due_when_next_run_has_passed():
    now = _utc(2026, 11, 13, 10, 0)
    assert is_due("@daily", last_run=_utc(2026, 11, 12, 0, 0), now=now)


def test_is_not_due_when_next_run_is_future():
    now = _utc(2026, 11, 13, 10, 0)
    assert not is_due("@daily", last_run=_utc(2026, 11, 13, 0, 0), now=now)


def test_dom_and_dow_both_restricted_fires_on_the_dom():
    result = compute_next_run("0 0 1 * 1", now=_utc(2025, 12, 31, 0, 0))
    assert result == _utc(2026, 1, 1, 0, 0)


def test_dom_and_dow_both_restricted_fires_on_the_dow():
    result = compute_next_run("0 0 15 * 5", now=_utc(2025, 12, 31, 0, 0))
    assert result == _utc(2026, 1, 2, 0, 0)


def test_feb_29_schedule_is_found_years_ahead():
    result = compute_next_run("0 0 29 2 *", now=_utc(2026, 3, 1, 0, 0))
    assert result == _utc(2028, 2, 29, 0, 0)


def test_star_step_day_field_follows_vixie_star_rule():
    # Vixie treats a field beginning with ``*`` (even ``*/2``) as a star field
    # and ANDs the two day fields; an explicit range does not start with ``*``
    # and therefore ORs.
    assert compute_next_run("0 0 */2 * 1", now=_utc(2026, 1, 1, 0, 0)) == _utc(2026, 1, 5, 0, 0)
    assert compute_next_run("0 0 1-31/2 * 1", now=_utc(2026, 1, 1, 0, 0)) == _utc(2026, 1, 3, 0, 0)


def test_feb_29_schedule_survives_a_non_leap_century():
    result = compute_next_run("0 0 29 2 *", now=_utc(2096, 3, 1, 0, 0))
    assert result == _utc(2104, 2, 29, 0, 0)


@pytest.mark.parametrize("expression", ["0 0 30 2 *", "0 0 31 2 *", "0 0 31 4 *"])
def test_impossible_date_still_raises(expression):
    with pytest.raises(ValueError, match="no upcoming run"):
        compute_next_run(expression, now=_utc(2026, 3, 1, 0, 0))


def test_star_step_dow_field_follows_vixie_star_rule():
    # Jan 12, 2026 is Monday (cron dow 1, not in */2 = {0,2,4,6}), so AND skips
    # Jan 12 and hits Feb 12 (Thursday, dow 4).
    assert compute_next_run("0 0 12 * */2", now=_utc(2026, 1, 1, 0, 0)) == _utc(2026, 2, 12, 0, 0)


def test_cron_converts_non_utc_now_before_stepping():
    est = timezone(timedelta(hours=-5))
    now_est = datetime(2026, 1, 1, 23, 30, tzinfo=est)  # 2026-01-02 04:30 UTC
    assert compute_next_run("0 5 * * *", now=now_est) == _utc(2026, 1, 2, 5, 0)
    assert compute_next_run("0 0 * * *", now=now_est) == _utc(2026, 1, 3, 0, 0)


@pytest.mark.parametrize("expression", ["20260601", "2026-06-01"])
def test_bare_iso_dates_do_not_treat_day_as_timezone_offset(expression):
    now = _utc(2026, 1, 1, 0, 0)
    assert compute_next_run(expression, now=now) == _utc(2026, 6, 1, 0, 0)
