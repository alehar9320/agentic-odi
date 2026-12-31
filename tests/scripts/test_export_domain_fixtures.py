"""The committed promote fixture must equal a fresh run of the Python service.

The fixture is the contract the Studio's local ``promoteEvidence`` port is
checked against, so it can only be trusted while it is generated, not typed.
Regenerate it with::

    uv run python scripts/export_domain_fixtures.py promote
"""

from __future__ import annotations

import json

import export_domain_fixtures
import pytest
from agentic_odi_core.models import Job, Outcome, Step
from agentic_odi_core.segmentation import OutcomeClusterStrategy


def test_committed_fixture_is_not_stale() -> None:
    assert export_domain_fixtures.main(["promote", "--check"]) == 0


def test_promote_fixture_covers_every_behaviour_the_port_must_reproduce() -> None:
    cases = {entry["case"] for entry in export_domain_fixtures.build_promote_fixture()}

    assert {
        "job_from_payload_name",
        "job_from_content_first_line",
        "job_from_evidence_name",
        "job_without_name_or_content",
        "outcome_claimed_confidence",
        "outcome_claimed_floor_inputs",
        "outcome_verified_confidence",
        "outcome_statement_overrides_evidence_name",
        "outcome_missing_scores",
        "outcome_missing_job",
        "outcome_repeat_promote_returns_existing",
        "outcome_force_creates_second",
        "unknown_target_is_refused",
    } <= cases


def test_every_case_records_either_a_result_or_a_named_refusal() -> None:
    for entry in export_domain_fixtures.build_promote_fixture():
        expected = entry["expected"]
        assert ("error" in expected) != ("kind" in expected), entry["case"]
        if "error" in expected:
            assert expected["message"], entry["case"]


@pytest.mark.parametrize("confidence", ["claimed", "verified"])
def test_outcome_inputs_are_discounted_by_confidence(confidence: str) -> None:
    entries = {
        entry["case"]: entry["expected"] for entry in export_domain_fixtures.build_promote_fixture()
    }
    claimed = entries[f"outcome_{confidence}_confidence"]

    assert claimed["importance"] <= 8.0
    assert claimed["satisfaction"] <= 3.0


def test_the_fixture_on_disk_is_the_one_core_renders() -> None:
    path = export_domain_fixtures.FIXTURES / "promote-evidence.json"
    assert (
        json.loads(path.read_text(encoding="utf-8"))
        == export_domain_fixtures.build_promote_fixture()
    )


def test_the_alternatives_fixture_is_not_stale() -> None:
    assert export_domain_fixtures.main(["alternatives", "--check"]) == 0


def test_the_alternatives_fixture_names_every_solution_state() -> None:
    steps = export_domain_fixtures.build_alternatives_fixture()["steps"]
    states = [step["expected"]["existing_solution"] for step in steps]

    assert set(states) == {"yes", "no_link_at_all", "no_linked_nothing"}


def test_the_segments_fixture_is_not_stale() -> None:
    assert export_domain_fixtures.main(["segments", "--check"]) == 0


def test_the_strategy_fixture_is_not_stale() -> None:
    assert export_domain_fixtures.main(["strategy", "--check"]) == 0


def test_the_segments_fixture_covers_every_canvas_the_port_must_reproduce() -> None:
    canvases = [entry["canvas"] for entry in export_domain_fixtures.build_segments_fixture()]

    assert canvases == [
        "empty",
        "all_unscored",
        "one_underserved_outcome",
        "mixed_served_and_underserved",
        "all_overserved",
        "multi_step_job",
    ]


def test_every_segment_fixture_canvas_is_reproducible_from_its_own_inputs() -> None:
    for entry in export_domain_fixtures.build_segments_fixture():
        jobs = [Job(**job) for job in entry["jobs"]]
        steps = [Step(**step) for step in entry["steps"]]
        outcomes = [Outcome(**outcome) for outcome in entry["outcomes"]]
        segments = OutcomeClusterStrategy(steps=steps).segment(jobs, outcomes)
        assert [export_domain_fixtures._segment_result(s) for s in segments] == entry["expected"]


def test_the_unscored_canvas_reports_no_verdict() -> None:
    segments = {
        entry["canvas"]: entry["expected"]
        for entry in export_domain_fixtures.build_segments_fixture()
    }["all_unscored"]

    assert segments[0]["verdict"] is None


def test_the_strategy_fixture_recommends_every_path_its_canvases_support() -> None:
    kinds = [
        None if entry["expected"] is None else entry["expected"]["kind"]
        for entry in export_domain_fixtures.build_strategy_fixture()
    ]

    assert kinds == [
        None,
        None,
        "differentiated",
        "differentiated",
        "disruptive",
        "differentiated",
    ]


def test_every_strategy_names_a_rejection_for_the_paths_it_did_not_choose() -> None:
    for entry in export_domain_fixtures.build_strategy_fixture():
        expected = entry["expected"]
        if expected is None:
            continue
        rejected = [path["kind"] for path in expected["rejected"]]
        assert expected["kind"] not in rejected
        assert len(rejected) == 2
        assert all(path["why"] for path in expected["rejected"])


def test_the_schedule_fixture_is_not_stale() -> None:
    assert export_domain_fixtures.main(["schedule", "--check"]) == 0


def test_every_schedule_case_names_its_due_items_and_next_runs() -> None:
    cases = export_domain_fixtures.schedule_fixture()["cases"]

    assert [case["name"] for case in cases] == [
        "never run, not yet due",
        "never run, due",
        "ran once, due again",
        "missed several periods catches up once",
        "cancelled is never due",
        "completed one-shot has no next run",
        "mixed board selects only due items in input order",
        "no stamped next run falls back to the expression",
        "cron step fields stride from their start",
        "invalid ISO timestamps are refused",
        "past ISO one-shot is refused",
        "future ISO date-only is a one-shot",
        "relative overflow is refused and large valid delays compute",
        "day-of-month and day-of-week are ORed when neither is a star",
        "a leap-day expression schedules beyond a one-year horizon",
    ]
    for case in cases:
        item_ids = [item["id"] for item in case["items"]]
        assert set(case["expected_next_run"]) == set(item_ids)
        assert set(case["expected_due_ids"]) <= set(item_ids)


def test_the_schedule_fixture_on_disk_is_the_one_core_renders() -> None:
    path = export_domain_fixtures.FIXTURES / "schedule.json"

    assert json.loads(path.read_text(encoding="utf-8")) == export_domain_fixtures.schedule_fixture()
