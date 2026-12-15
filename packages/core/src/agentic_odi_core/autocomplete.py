"""Pure local journey-aware autocomplete engine for ODI chat surfaces."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Literal

JourneyStage = Literal[
    "no_job",
    "no_outcomes",
    "unscored_outcomes",
    "needs_evidence",
    "underserved_ready",
    "explore",
]

SuggestionSource = Literal["journey", "odi", "entity"]

_STAGE_HINTS: dict[JourneyStage, str] = {
    "no_job": "Help me name the job my customers are trying to get done.",
    "no_outcomes": "Help me draft desired outcomes for my job in ODI form.",
    "unscored_outcomes": "Help me rate the importance and satisfaction of my outcomes.",
    "needs_evidence": "I heard something from a customer. Help me capture it as evidence.",
    "underserved_ready": "Pressure-test a bet on my most underserved outcome.",
    "explore": "Show me where the market is most underserved.",
}

_ODI_OPENERS: tuple[str, ...] = (
    "Minimize the time it takes to ",
    "Minimize the likelihood of ",
    "Increase the ability to ",
)

_MAX_ENTITIES = 20
_MAX_ENTITY_CHARS = 80


@dataclass(frozen=True)
class JourneyState:
    """Snapshot of the user's current position in the ODI discovery loop."""

    job_count: int = 0
    outcome_count: int = 0
    scored_outcome_count: int = 0
    underserved_count: int = 0
    evidence_count: int = 0
    job_names: tuple[str, ...] = ()
    outcome_statements: tuple[str, ...] = ()


@dataclass(frozen=True)
class AutocompleteSuggestion:
    """A single local completion candidate."""

    full_text: str
    suffix: str
    stage: JourneyStage
    source: SuggestionSource


def detect_journey_stage(state: JourneyState) -> JourneyStage:
    """Return the user's current ODI journey stage."""
    if state.job_count == 0:
        return "no_job"
    if state.outcome_count == 0:
        return "no_outcomes"
    if state.scored_outcome_count < state.outcome_count:
        return "unscored_outcomes"
    if state.evidence_count == 0:
        return "needs_evidence"
    if state.underserved_count > 0:
        return "underserved_ready"
    return "explore"


def _candidates(state: JourneyState, stage: JourneyStage) -> list[tuple[str, SuggestionSource]]:
    items: list[tuple[str, SuggestionSource]] = [(_STAGE_HINTS[stage], "journey")]
    if state.job_count > 0:
        for opener in _ODI_OPENERS:
            items.append((opener, "odi"))
    for raw_job in state.job_names[:_MAX_ENTITIES]:
        job = raw_job.strip()[:_MAX_ENTITY_CHARS]
        if job:
            items.append((f"Draft desired outcomes for {job}", "entity"))
            items.append((f"Map the job steps for {job}", "entity"))
    for raw_outcome in state.outcome_statements[:_MAX_ENTITIES]:
        outcome = raw_outcome.strip()[:_MAX_ENTITY_CHARS]
        if outcome:
            items.append((f"Capture customer evidence for: {outcome}", "entity"))
    return items


def suggest_completion(
    draft: str,
    state: JourneyState | None,
) -> AutocompleteSuggestion | None:
    """Predict a journey-aware hint (empty draft) or inline completion (typing)."""
    if state is None:
        return None
    if "\n" in draft or draft.startswith("/"):
        return None

    stage = detect_journey_stage(state)
    if draft == "":
        hint = _STAGE_HINTS[stage]
        return AutocompleteSuggestion(
            full_text=hint,
            suffix=hint,
            stage=stage,
            source="journey",
        )

    if len(draft) < 2:
        return None

    lowered = draft.lower()
    for candidate, source in _candidates(state, stage):
        if len(candidate) > len(draft) and candidate.lower().startswith(lowered):
            suffix = candidate[len(draft) :]
            return AutocompleteSuggestion(
                full_text=draft + suffix,
                suffix=suffix,
                stage=stage,
                source=source,
            )
    return None
