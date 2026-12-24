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


# -- stage 5 + 6: segments and strategy --------------------------------


def test_the_segments_fixture_is_not_stale() -> None:
    assert export_domain_fixtures.main(["segments", "--check"]) == 0


def test_the_strategy_fixture_is_not_stale() -> None:
    assert export_domain_fixtures.main(["strategy", "--check"]) == 0


def test_both_slices_pin_the_same_six_canvases() -> None:
    expected = {
        "empty",
        "all_unscored",
        "one_underserved",
        "mixed_served_underserved",
        "all_overserved",
        "multi_step",
    }
    segments = export_domain_fixtures.build_segments_fixture()["canvases"]
    strategy = export_domain_fixtures.build_strategy_fixture()["canvases"]

    assert {canvas["canvas"] for canvas in segments} == expected
    assert {canvas["canvas"] for canvas in strategy} == expected


def test_the_segments_fixture_covers_every_verdict_and_basis() -> None:
    canvases = export_domain_fixtures.build_segments_fixture()["canvases"]
    verdicts = {segment["verdict"] for canvas in canvases for segment in canvas["expected"]}
    bases = {segment["basis"] for canvas in canvases for segment in canvas["expected"]}

    assert {"underserved", "overserved", "appropriately_served", None} <= verdicts
    assert {"job_step_inference", "research_evidence"} <= bases


def test_a_group_of_one_is_never_a_segment() -> None:
    canvases = export_domain_fixtures.build_segments_fixture()["canvases"]
    multi = next(canvas for canvas in canvases if canvas["canvas"] == "multi_step")
    clustered = {oid for segment in multi["expected"] for oid in segment["outcome_ids"]}

    # step-file and the job-as-a-whole each hold a single outcome, so neither
    # becomes a segment — they stay unclustered rather than inflating a market.
    assert "o-file-speed" not in clustered
    assert "o-file-overall" not in clustered


def test_the_strategy_fixture_covers_every_reachable_path() -> None:
    canvases = export_domain_fixtures.build_strategy_fixture()["canvases"]
    kinds = {canvas["expected"]["kind"] if canvas["expected"] else None for canvas in canvases}

    # new_market needs an orphan outcome, which the six canvases do not carry;
    # the reachable paths here are differentiated, disruptive and "no bet".
    assert {"differentiated", "disruptive", None} <= kinds
    for canvas in canvases:
        expected = canvas["expected"]
        if expected is None:
            continue
        assert {entry["kind"] for entry in expected["rejected"]} == {
            "differentiated",
            "disruptive",
            "new_market",
        } - {expected["kind"]}


def test_the_committed_segments_fixture_is_what_core_renders() -> None:
    path = export_domain_fixtures.FIXTURES / "segments.json"
    assert (
        json.loads(path.read_text(encoding="utf-8"))
        == export_domain_fixtures.build_segments_fixture()
    )


def test_the_committed_strategy_fixture_is_what_core_renders() -> None:
    path = export_domain_fixtures.FIXTURES / "strategy.json"
    assert (
        json.loads(path.read_text(encoding="utf-8"))
        == export_domain_fixtures.build_strategy_fixture()
    )
