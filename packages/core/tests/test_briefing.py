"""The briefing is data: every line points at a record, and an empty night says so."""

from __future__ import annotations

import pytest
from agentic_odi_core.briefing import MAX_TEXT_LENGTH, Briefing, BriefingItem, build_briefing


def test_three_changes_become_three_items_in_a_stable_order() -> None:
    briefing = build_briefing(
        {
            "run_id": "run-1",
            "created_at": "2026-11-04T02:00:00+00:00",
            "changes": [
                {
                    "kind": "added",
                    "text": "Two new quotes mention onboarding",
                    "record_id": "EV-1",
                    "record_kind": "evidence",
                },
                {
                    "kind": "changed",
                    "text": "O-12 rose to 14.2",
                    "record_id": "O-12",
                    "record_kind": "outcome",
                },
                {
                    "kind": "failed",
                    "text": "One schedule failed",
                    "record_id": "work-3",
                    "record_kind": "agent_work",
                },
            ],
        }
    )

    assert [item.kind for item in briefing.items] == ["added", "changed", "failed"]
    assert [item.record_id for item in briefing.items] == ["EV-1", "O-12", "work-3"]
    assert [item.record_kind for item in briefing.items] == ["evidence", "outcome", "agent_work"]
    assert briefing.items[1].text == "O-12 rose to 14.2"
    assert briefing.run_id == "run-1"


def test_an_empty_result_is_zero_items() -> None:
    assert build_briefing({"run_id": "run-1", "changes": []}).items == ()
    assert build_briefing({"run_id": "run-1"}).items == ()
    assert build_briefing(None).items == ()


def test_an_item_without_a_record_id_is_rejected_by_the_constructor() -> None:
    with pytest.raises(ValueError):
        BriefingItem(kind="added", text="Something happened", record_id="", record_kind="outcome")


def test_an_item_with_an_unknown_kind_is_rejected_by_the_constructor() -> None:
    with pytest.raises(ValueError):
        BriefingItem(
            kind="guessed", text="Something happened", record_id="O-1", record_kind="outcome"
        )


def test_a_change_without_a_record_is_dropped_not_dressed_up() -> None:
    briefing = build_briefing(
        {
            "run_id": "run-1",
            "changes": [
                {"kind": "added", "text": "no record here", "record_kind": "outcome"},
                {
                    "kind": "added",
                    "text": "a real line",
                    "record_id": "O-1",
                    "record_kind": "outcome",
                },
            ],
        }
    )

    assert [item.record_id for item in briefing.items] == ["O-1"]


def test_a_line_at_the_length_limit_is_accepted_and_one_over_is_rejected() -> None:
    accepted = BriefingItem(
        kind="added", text="x" * MAX_TEXT_LENGTH, record_id="O-1", record_kind="outcome"
    )

    assert accepted.text == "x" * MAX_TEXT_LENGTH
    with pytest.raises(ValueError, match=str(MAX_TEXT_LENGTH)):
        BriefingItem(
            kind="added",
            text="x" * (MAX_TEXT_LENGTH + 1),
            record_id="O-1",
            record_kind="outcome",
        )


def test_a_line_that_is_just_its_record_id_is_rejected() -> None:
    with pytest.raises(ValueError, match="prose"):
        BriefingItem(kind="added", text="O-1", record_id="O-1", record_kind="outcome")


def test_a_change_with_an_invalid_line_is_dropped_not_dressed_up() -> None:
    briefing = build_briefing(
        {
            "run_id": "run-1",
            "changes": [
                {
                    "kind": "added",
                    "text": "x" * (MAX_TEXT_LENGTH + 1),
                    "record_id": "O-1",
                    "record_kind": "outcome",
                },
                {
                    "kind": "added",
                    "text": "O-2",
                    "record_id": "O-2",
                    "record_kind": "outcome",
                },
                {
                    "kind": "added",
                    "text": "a real line",
                    "record_id": "O-3",
                    "record_kind": "outcome",
                },
            ],
        }
    )

    assert [item.record_id for item in briefing.items] == ["O-3"]


def test_the_briefing_serialises_to_the_read_route_shape() -> None:
    briefing = Briefing(
        run_id="run-1",
        created_at="2026-11-04T02:00:00+00:00",
        items=(
            BriefingItem(
                kind="changed", text="O-12 rose to 14.2", record_id="O-12", record_kind="outcome"
            ),
        ),
    )

    assert briefing.as_dict() == {
        "run_id": "run-1",
        "created_at": "2026-11-04T02:00:00+00:00",
        "items": [
            {
                "kind": "changed",
                "text": "O-12 rose to 14.2",
                "record_id": "O-12",
                "record_kind": "outcome",
            }
        ],
    }
