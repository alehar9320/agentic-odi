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


@pytest.mark.parametrize("domain", sorted(export_domain_fixtures.GENERATORS))
def test_every_committed_fixture_is_what_core_produces(domain: str) -> None:
    """Every fixture is generated, so a port can only be trusted while this holds."""
    assert export_domain_fixtures.main([domain, "--check"]) == 0


def test_the_segmentation_canvases_cover_every_verdict_and_every_path() -> None:
    cases = export_domain_fixtures.build_domain_canvases()
    verdicts = {segment["verdict"] for case in cases for segment in case["expected"]["segments"]}
    kinds = {
        case["expected"]["strategy"]["kind"]
        for case in cases
        if case["expected"]["strategy"] is not None
    }

    assert verdicts == {"underserved", "overserved", "appropriately_served", None}
    assert kinds == {"differentiated", "disruptive", "new_market"}
    assert any(case["expected"]["unclustered"] for case in cases)
    assert any(case["expected"]["strategy"] is None for case in cases)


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
