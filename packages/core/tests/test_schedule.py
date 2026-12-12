from datetime import datetime, timezone

import pytest
from agentic_odi_core.schedule import (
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



def test_is_due_when_next_run_has_passed():
    now = _utc(2026, 11, 13, 10, 0)
    assert is_due("@daily", last_run=_utc(2026, 11, 12, 0, 0), now=now)


def test_is_not_due_when_next_run_is_future():
    now = _utc(2026, 11, 13, 10, 0)
    assert not is_due("@daily", last_run=_utc(2026, 11, 13, 0, 0), now=now)
