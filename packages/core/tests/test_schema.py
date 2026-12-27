import agentic_odi_core.models as models
from agentic_odi_core import odi_schema
from pydantic import BaseModel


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

    # The previously missing persisted entities, pinned by name so a regression is legible.
    assert {
        "Alternative",
        "AlternativeLink",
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
    # added to _SCHEMA_MODELS in schema.py. ``Rejection`` is the one exception:
    # it is a component of a Decision, not an entity of its own, so it stays
    # inside Decision's schema and is pinned there instead.
    defined = {
        name
        for name, obj in vars(models).items()
        if isinstance(obj, type)
        and issubclass(obj, BaseModel)
        and obj.__module__ == models.__name__
    }
    nested_components = {"Rejection"}
    assert set(schema) == defined - nested_components
    assert "Rejection" in schema["Decision"]["$defs"]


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
