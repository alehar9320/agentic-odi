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


def test_committed_segments_fixture_is_not_stale() -> None:
    assert export_domain_fixtures.main(["segments", "--check"]) == 0


def test_committed_strategy_fixture_is_not_stale() -> None:
    assert export_domain_fixtures.main(["strategy", "--check"]) == 0


def test_segments_fixture_covers_the_representative_canvases() -> None:
    canvases = {
        entry["canvas"] for entry in export_domain_fixtures.build_segments_fixture()["canvases"]
    }

    assert {
        "empty",
        "all_unscored",
        "one_underserved",
        "mixed_served_and_underserved",
        "all_overserved",
        "multi_step_job",
    } <= canvases


def test_every_segment_records_the_fields_the_browser_port_returns() -> None:
    for entry in export_domain_fixtures.build_segments_fixture()["canvases"]:
        for segment in entry["expected"]["segments"]:
            assert set(segment) == {
                "job_id",
                "name",
                "people",
                "people_inferred",
                "basis",
                "job_statement",
                "outcome_ids",
                "verdict",
                "rationale",
                "confidence",
            }, entry["canvas"]


def test_strategy_fixture_pins_all_three_paths_and_the_empty_answer() -> None:
    expected = [
        entry["expected"] for entry in export_domain_fixtures.build_strategy_fixture()["canvases"]
    ]

    assert {item["kind"] for item in expected if item is not None} == {
        "differentiated",
        "disruptive",
        "new_market",
    }
    assert None in expected


def test_a_recommendation_carries_the_two_paths_it_beat() -> None:
    for entry in export_domain_fixtures.build_strategy_fixture()["canvases"]:
        expected = entry["expected"]
        if expected is None:
            continue
        assert {item["kind"] for item in expected["rejected"]} == {
            "differentiated",
            "disruptive",
            "new_market",
        } - {expected["kind"]}
        assert all(item["why"] for item in expected["rejected"])
