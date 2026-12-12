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
    BetRecord,
    Brief,
    BusinessValue,
    CandidateSolution,
    ClaimCheck,
    ClaimSkip,
    Conversation,
    CustomerOutcome,
    CustomerValue,
    DecisionRecord,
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
    SurveyInputSet,
    ValueMetric,
)

_SCHEMA_MODELS: dict[str, type[BaseModel]] = {
    "Job": Job,
    "Step": Step,
    "Outcome": Outcome,
    "OutcomeAlignment": OutcomeAlignment,
    "ValueMetric": ValueMetric,
    "CustomerValue": CustomerValue,
    "BusinessValue": BusinessValue,
    "CustomerOutcome": CustomerOutcome,
    "Alternative": Alternative,
    "AlternativeLink": AlternativeLink,
    "Evidence": Evidence,
    "OutcomeCandidate": OutcomeCandidate,
    "ExtractedCandidate": ExtractedCandidate,
    "DecisionRecord": DecisionRecord,
    "BetRecord": BetRecord,
    "MeasurementRecord": MeasurementRecord,
    "Segment": Segment,
    "Strategy": Strategy,
    "CandidateSolution": CandidateSolution,
    "Study": Study,
    "V2MOM": V2MOM,
    "ScheduledWork": ScheduledWork,
    "ScoreSnapshot": ScoreSnapshot,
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
