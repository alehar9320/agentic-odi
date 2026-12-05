"""Tests for the pure local journey-aware autocomplete engine."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from agentic_odi_core.autocomplete import (
    AutocompleteSuggestion,
    JourneyState,
    detect_journey_stage,
    suggest_completion,
)

_FIXTURE_PATH = Path(__file__).parent / "fixtures" / "autocomplete_golden.json"
_GOLDEN_CASES: list[dict[str, Any]] = json.loads(_FIXTURE_PATH.read_text(encoding="utf-8"))


def _to_state(raw: dict[str, Any] | None) -> JourneyState | None:
    if raw is None:
        return None
    return JourneyState(
        job_count=raw["jobCount"],
        outcome_count=raw["outcomeCount"],
        scored_outcome_count=raw["scoredOutcomeCount"],
        underserved_count=raw["underservedCount"],
        evidence_count=raw["evidenceCount"],
        job_names=tuple(raw["jobNames"]),
        outcome_statements=tuple(raw["outcomeStatements"]),
    )


@pytest.mark.parametrize("case", _GOLDEN_CASES, ids=[c["name"] for c in _GOLDEN_CASES])
def test_golden_autocomplete(case: dict[str, Any]) -> None:
    state = _to_state(case["state"])
    result = suggest_completion(case["draft"], state)
    expected = case["expected"]
    if expected is None:
        assert result is None
    else:
        assert result == AutocompleteSuggestion(
            full_text=expected["fullText"],
            suffix=expected["suffix"],
            stage=expected["stage"],
            source=expected["source"],
        )


@pytest.mark.parametrize(
    ("state", "expected_stage"),
    [
        (JourneyState(job_count=0), "no_job"),
        (JourneyState(job_count=1, outcome_count=0), "no_outcomes"),
        (JourneyState(job_count=1, outcome_count=2, scored_outcome_count=1), "unscored_outcomes"),
        (
            JourneyState(
                job_count=1,
                outcome_count=2,
                scored_outcome_count=2,
                evidence_count=0,
            ),
            "needs_evidence",
        ),
        (
            JourneyState(
                job_count=1,
                outcome_count=2,
                scored_outcome_count=2,
                evidence_count=1,
                underserved_count=1,
            ),
            "underserved_ready",
        ),
        (
            JourneyState(
                job_count=1,
                outcome_count=2,
                scored_outcome_count=2,
                evidence_count=1,
                underserved_count=0,
            ),
            "explore",
        ),
    ],
)
def test_detect_journey_stage(state: JourneyState, expected_stage: str) -> None:
    assert detect_journey_stage(state) == expected_stage
