"""The briefing names what changed and the record behind every line."""

from dataclasses import FrozenInstanceError
from datetime import datetime, timezone

import pytest
from agentic_odi_core.briefing import (
    Briefing,
    BriefingItem,
    RecordChange,
    RunResult,
    briefing_from_dict,
    build_briefing,
)

AT = datetime(2026, 12, 30, 2, 0, tzinfo=timezone.utc)


def _result(*changes: RecordChange, failure: BriefingItem | None = None) -> RunResult:
    return RunResult(run_id="run-1", created_at=AT, changes=changes, failure=failure)


def test_three_changes_become_three_items_in_the_order_the_run_found_them() -> None:
    briefing = build_briefing(
        _result(
            RecordChange("added", "q-1", "quote", "onboarding is manual"),
            RecordChange("changed", "o-12", "outcome", "Minimize setup time"),
            RecordChange("added", "e-3", "evidence", "churn interview"),
        )
    )

    assert [item.kind for item in briefing.items] == ["added", "changed", "added"]
    assert [item.record_id for item in briefing.items] == ["q-1", "o-12", "e-3"]
    assert [item.record_kind for item in briefing.items] == ["quote", "outcome", "evidence"]
    assert [item.text for item in briefing.items] == [
        "New quote: onboarding is manual",
        "Changed outcome: Minimize setup time",
        "New evidence: churn interview",
    ]
    assert briefing.run_id == "run-1"
    assert briefing.created_at == AT
    assert not briefing.is_empty


def test_an_empty_night_has_zero_items_rather_than_an_invented_sentence() -> None:
    briefing = build_briefing(_result())

    assert briefing.items == ()
    assert briefing.is_empty


def test_an_item_without_a_record_is_rejected() -> None:
    with pytest.raises(ValueError, match="name the record"):
        BriefingItem(kind="added", text="Something happened", record_id="  ", record_kind="quote")


def test_an_item_must_name_the_kind_of_record_it_points_at() -> None:
    with pytest.raises(ValueError, match="kind of record"):
        BriefingItem(kind="added", text="New quote: hi", record_id="q-1", record_kind="")


def test_an_unknown_kind_is_rejected() -> None:
    with pytest.raises(ValueError, match="unknown briefing kind"):
        BriefingItem(kind="deleted", text="Gone", record_id="q-1", record_kind="quote")  # type: ignore[arg-type]


def test_a_raw_id_is_not_a_sentence() -> None:
    with pytest.raises(ValueError, match="words, not a raw id"):
        BriefingItem(kind="changed", text="o-12", record_id="o-12", record_kind="outcome")
    with pytest.raises(ValueError, match="words, not a raw id"):
        RecordChange("changed", "o-12", "outcome", "o-12")


def test_a_failed_run_is_the_last_item_and_points_at_its_scheduled_work() -> None:
    failure = BriefingItem(
        kind="failed",
        text="A scheduled run failed: overnight scan",
        record_id="work-7",
        record_kind="scheduled_work",
    )

    briefing = build_briefing(
        _result(RecordChange("added", "q-1", "quote", "onboarding is manual"), failure=failure)
    )

    assert [item.kind for item in briefing.items] == ["added", "failed"]
    assert briefing.items[-1] == failure


def test_a_run_failure_must_have_kind_failed() -> None:
    wrong_kind = BriefingItem(
        kind="added",
        text="New quote: hi",
        record_id="q-1",
        record_kind="scheduled_work",
    )
    with pytest.raises(ValueError, match="kind 'failed'"):
        build_briefing(_result(failure=wrong_kind))


def test_a_run_failure_must_point_at_scheduled_work() -> None:
    wrong_record = BriefingItem(
        kind="failed",
        text="Import failed",
        record_id="q-1",
        record_kind="quote",
    )
    with pytest.raises(ValueError, match="scheduled_work"):
        build_briefing(_result(failure=wrong_record))


def test_a_briefing_belongs_to_one_run() -> None:
    with pytest.raises(ValueError, match="one run"):
        build_briefing(RunResult(run_id=" ", created_at=AT))


def test_the_briefing_is_frozen_data() -> None:
    briefing = build_briefing(_result(RecordChange("added", "q-1", "quote", "hi")))

    assert isinstance(briefing, Briefing)
    with pytest.raises(FrozenInstanceError):
        briefing.run_id = "run-2"  # type: ignore[misc]


def test_the_briefing_surface_is_exported_from_the_package() -> None:
    import agentic_odi_core as core

    assert core.build_briefing is build_briefing
    assert core.Briefing is Briefing
    for name in ("Briefing", "BriefingItem", "RecordChange", "RunResult", "build_briefing"):
        assert name in core.__all__


def test_a_briefing_survives_a_store_round_trip() -> None:
    """The payload an event carries rebuilds the same record, ids and all."""
    briefing = build_briefing(
        _result(
            RecordChange("added", "q-1", "quote", "hi"),
            RecordChange("changed", "O-12", "outcome", "rose to 14.2"),
        )
    )

    payload = briefing.as_dict()
    rebuilt = briefing_from_dict(payload)

    assert payload["created_at"] == AT.isoformat()
    assert rebuilt == briefing
    assert [item.record_id for item in rebuilt.items] == ["q-1", "O-12"]


def test_an_empty_briefing_round_trips_as_an_empty_night() -> None:
    rebuilt = briefing_from_dict(build_briefing(RunResult(run_id="run-1", created_at=AT)).as_dict())

    assert rebuilt.is_empty
    assert rebuilt.run_id == "run-1"
