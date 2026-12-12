from pydantic import BaseModel

import agentic_odi_core.models as models
from agentic_odi_core import odi_schema


def test_schema_exposes_every_odi_entity() -> None:
    schema = odi_schema()

    assert {
        "Job",
        "Step",
        "Outcome",
        "ValueMetric",
        "CustomerValue",
        "BusinessValue",
        "CustomerOutcome",
        "Evidence",
        "V2MOM",
        "Link",
    } <= set(schema)

    # The later persisted entities, pinned by name so a regression is legible.
    assert {
        "Brief",
        "ClaimCheck",
        "ClaimSkip",
        "Conversation",
        "Message",
        "Observation",
        "Signal",
    } <= set(schema)

    # Completeness drift-guard: every BaseModel defined in models.py is
    # registered, and nothing else is. A new model fails here until it is
    # added to _SCHEMA_MODELS in schema.py.
    defined = {
        name
        for name, obj in vars(models).items()
        if isinstance(obj, type)
        and issubclass(obj, BaseModel)
        and obj.__module__ == models.__name__
    }
    assert set(schema) == defined


def test_schema_is_json_schema_shaped() -> None:
    job_schema = odi_schema()["Job"]

    assert job_schema["type"] == "object"
    assert "name" in job_schema["properties"]
    assert "id" in job_schema["properties"]


def test_schema_includes_the_candidate_solution_entity() -> None:
    candidate_schema = odi_schema()["CandidateSolution"]

    assert "title" in candidate_schema["properties"]
    assert "outcome_ids" in candidate_schema["properties"]
    assert "proposed" in candidate_schema["$defs"]["CandidateStatus"]["enum"]
