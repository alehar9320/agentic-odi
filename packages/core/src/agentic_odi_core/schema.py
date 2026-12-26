"""Canonical JSON schemas for every ODI entity.

These schemas are the machine-readable contract used by agents, connectors, and
CLI consumers. They are derived from the Pydantic models so there is exactly one
definition of the ODI dataset.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel

from agentic_odi_core.models import (
    V2MOM,
    Alternative,
    AlternativeLink,
    Bet,
    BetRecord,
    Brief,
    BusinessValue,
    CandidateSolution,
    ClaimCheck,
    ClaimSkip,
    Conversation,
    CustomerOutcome,
    CustomerValue,
    Decision,
    DecisionRecord,
    DisproofCondition,
    Evidence,
    ExtractedCandidate,
    Interview,
    InterviewQuote,
    Job,
    Link,
    MeasurementRecord,
    Message,
    Observation,
    Outcome,
    OutcomeAlignment,
    OutcomeCandidate,
    ScheduledWork,
    ScoreSnapshot,
    Segment,
    Signal,
    Step,
    Strategy,
    Study,
    StudyUsage,
    SurveyInputSet,
    Theme,
    ValueMetric,
)

#: The version of the canonical entity schema. It is stamped on exported
#: artifacts (M3-11.2/ALH-171) so a file says which shape it was read from. It
#: is a code-owned constant, not a measurement: bump it when a persisted field's
#: meaning changes.
SCHEMA_VERSION = 1

_SCHEMA_MODELS: dict[str, type[BaseModel]] = {
    "Job": Job,
    "Step": Step,
    "Outcome": Outcome,
    "OutcomeAlignment": OutcomeAlignment,
    "ValueMetric": ValueMetric,
    "CustomerValue": CustomerValue,
    "BusinessValue": BusinessValue,
    "CustomerOutcome": CustomerOutcome,
    "Decision": Decision,
    "Alternative": Alternative,
    "AlternativeLink": AlternativeLink,
    "Evidence": Evidence,
    "ScoreSnapshot": ScoreSnapshot,
    "Bet": Bet,
    "DisproofCondition": DisproofCondition,
    "OutcomeCandidate": OutcomeCandidate,
    "ExtractedCandidate": ExtractedCandidate,
    "DecisionRecord": DecisionRecord,
    "BetRecord": BetRecord,
    "MeasurementRecord": MeasurementRecord,
    "Segment": Segment,
    "Strategy": Strategy,
    "CandidateSolution": CandidateSolution,
    "Study": Study,
    "StudyUsage": StudyUsage,
    "Theme": Theme,
    "V2MOM": V2MOM,
    "ScheduledWork": ScheduledWork,
    "SurveyInputSet": SurveyInputSet,
    "Interview": Interview,
    "InterviewQuote": InterviewQuote,
    "Link": Link,
    "Conversation": Conversation,
    "Message": Message,
    "Observation": Observation,
    "Signal": Signal,
    "Brief": Brief,
    "ClaimCheck": ClaimCheck,
    "ClaimSkip": ClaimSkip,
}


def odi_schema() -> dict[str, Any]:
    """Return the JSON schema for each ODI entity keyed by model name."""
    return {name: model.model_json_schema() for name, model in _SCHEMA_MODELS.items()}
