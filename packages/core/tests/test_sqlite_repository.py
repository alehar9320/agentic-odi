"""Tests for the SQLite-backed repository and its event-sourced snapshot."""

from __future__ import annotations

import logging
import sqlite3

import pytest
from agentic_odi_core.errors import ConflictError, ValidationError
from agentic_odi_core.errors import ValidationError as OdiValidationError
from agentic_odi_core.mapping import OutcomeProposal
from agentic_odi_core.models import (
    BusinessImpactCategory,
    BusinessValue,
    CandidateSolution,
    CandidateStatus,
    CustomerOutcome,
    CustomerValue,
    Direction,
    Evidence,
    ExtractedCandidate,
    Interview,
    Job,
    Link,
    Outcome,
    OutcomeCandidate,
    RelationshipType,
    Segment,
    SegmentVerdict,
    Signal,
    SignalKind,
    Step,
    Strategy,
    StrategyKind,
)
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.services import CustomerOutcomeNotFoundError, ODIService
from agentic_odi_core.sqlite_repository import SQLiteRepository


def _customer_outcome(job_id: str, *, outcome_id: str = "co-1") -> CustomerOutcome:
    return CustomerOutcome(
        id=outcome_id,
        job_id=job_id,
        customer_value=CustomerValue(
            direction=Direction.MINIMIZE,
            unit_of_measure="minutes",
            object_of_control="time to onboard",
            statement="Minimize the time it takes to onboard",
            importance=8.0,
            satisfaction=4.0,
        ),
        business_value=BusinessValue(
            category=BusinessImpactCategory.REVENUE_GROWTH,
            statement="Increase expansion revenue",
        ),
    )


def test_add_and_read_back_every_entity(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))
    job = repo.add_job(Job(id="job-1", name="Onboard customers"))
    step = repo.add_step(Step(id="step-1", job_id="job-1", name="Prepare", order=1))
    outcome = repo.add_outcome(
        Outcome(
            id="outcome-1",
            job_id="job-1",
            step_id="step-1",
            statement="Minimize time",
            importance=5.0,
            satisfaction=5.0,
        )
    )
    customer_outcome = repo.add_customer_outcome(_customer_outcome("job-1"))

    assert repo.list_jobs() == [job]
    assert repo.get_job("job-1") == job
    assert repo.get_job("missing") is None
    assert repo.get_steps_for_job("job-1") == [step]
    assert repo.get_outcomes("job-1") == [outcome]
    assert repo.get_outcomes("job-1", step_id="step-1") == [outcome]
    assert repo.get_outcomes("job-1", step_id="other") == []
    assert repo.get_customer_outcome("co-1") == customer_outcome
    assert repo.get_customer_outcome("missing") is None
    assert repo.list_customer_outcomes() == [customer_outcome]
    assert repo.list_customer_outcomes("job-1") == [customer_outcome]
    assert repo.list_customer_outcomes("other") == []


def test_snapshot_reloads_every_event_type_from_disk(tmp_path) -> None:
    db_path = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path)
    repo.add_job(Job(id="job-1", name="Onboard customers"))
    repo.add_step(Step(id="step-1", job_id="job-1", name="Prepare", order=1))
    repo.add_outcome(
        Outcome(
            id="outcome-1",
            job_id="job-1",
            statement="Minimize time",
            importance=5.0,
            satisfaction=5.0,
        )
    )
    created = repo.add_customer_outcome(_customer_outcome("job-1"))
    customer_value = created.customer_value.model_dump()
    customer_value["importance"] = 9.0
    repo.update_customer_outcome("co-1", {"customer_value": customer_value})

    reloaded = SQLiteRepository(db_path)

    assert reloaded.get_job("job-1") is not None
    assert reloaded.get_steps_for_job("job-1")[0].name == "Prepare"
    assert reloaded.get_outcomes("job-1")[0].statement == "Minimize time"
    reloaded_outcome = reloaded.get_customer_outcome("co-1")
    assert reloaded_outcome is not None
    assert reloaded_outcome.customer_value.importance == 9.0


def test_snapshot_drops_customer_outcomes_after_delete_event(tmp_path) -> None:
    db_path = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path)
    repo.add_customer_outcome(_customer_outcome("job-1"))
    assert repo.delete_customer_outcome("co-1") is True

    reloaded = SQLiteRepository(db_path)

    assert reloaded.get_customer_outcome("co-1") is None


def test_snapshot_skips_invalid_update_events(tmp_path) -> None:
    db_path = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path)
    repo.add_customer_outcome(_customer_outcome("job-1"))
    repo.store.append(
        "CUSTOMER_OUTCOME_UPDATED",
        {"id": "co-1", "updates": {"customer_value": {"importance": 99.0}}},
    )

    reloaded = SQLiteRepository(db_path)

    reloaded_outcome = reloaded.get_customer_outcome("co-1")
    assert reloaded_outcome is not None
    assert reloaded_outcome.customer_value.importance == 8.0


def test_update_customer_outcome_returns_none_for_missing_id(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))

    assert repo.update_customer_outcome("missing", {}) is None


def test_invalid_customer_outcome_update_raises_validation_error_both_backends(
    tmp_path,
) -> None:
    repos = (InMemoryRepository(), SQLiteRepository(str(tmp_path / "odi.db")))
    for repo in repos:
        repo.add_customer_outcome(_customer_outcome("job-1"))
        valid_cv = _customer_outcome("job-1").customer_value.model_dump()
        invalid_cv = {**valid_cv, "importance": 999.0}
        with pytest.raises(ValidationError, match="importance") as exc_info:
            repo.update_customer_outcome("co-1", {"customer_value": invalid_cv})
        assert "999" not in str(exc_info.value)
        stored = repo.get_customer_outcome("co-1")
        assert stored is not None
        assert stored.customer_value.importance == 8.0


def test_invalid_customer_outcome_update_is_validation_error_not_not_found(tmp_path) -> None:
    repos = (InMemoryRepository(), SQLiteRepository(str(tmp_path / "odi.db")))
    for repo in repos:
        svc = ODIService(repo)
        repo.add_customer_outcome(_customer_outcome("job-1"))
        valid_cv = _customer_outcome("job-1").customer_value.model_dump()
        invalid_cv = {**valid_cv, "importance": 999.0}
        with pytest.raises(ValidationError, match="importance"):
            svc.update_customer_outcome("co-1", {"customer_value": invalid_cv})
        assert svc.get_customer_outcome("co-1").customer_value.importance == 8.0
        with pytest.raises(CustomerOutcomeNotFoundError):
            svc.update_customer_outcome("missing", {"customer_value": valid_cv})


def test_invalid_evidence_and_segment_updates_raise_validation_error_both_backends(
    tmp_path,
) -> None:
    repos = (InMemoryRepository(), SQLiteRepository(str(tmp_path / "odi.db")))
    for repo in repos:
        repo.add_evidence(
            Evidence(
                id="ev-1",
                source_name="source",
                source_kind="manual",
                name="label",
                content="body",
            )
        )
        with pytest.raises(ValidationError, match="impact") as exc_info:
            repo.update_evidence("ev-1", {"impact": "bogus999"})
        assert "bogus999" not in str(exc_info.value)
        stored_evidence = repo.get_evidence("ev-1")
        assert stored_evidence is not None
        assert stored_evidence.impact == "medium"

        repo.add_segment(
            Segment(
                id="seg-1",
                name="seg",
                people="platform engineers",
                job_statement="rotate secrets",
                rationale="because outcomes",
                confidence=0.5,
            )
        )
        with pytest.raises(ValidationError, match="confidence") as exc_info:
            repo.update_segment("seg-1", {"confidence": 999.0})
        assert "999" not in str(exc_info.value)
        stored_segment = repo.get_segment("seg-1")
        assert stored_segment is not None
        assert stored_segment.confidence == 0.5


def test_update_customer_outcome_raises_for_invalid_update(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))
    repo.add_customer_outcome(_customer_outcome("job-1"))

    # #1420: invalid input must be distinguishable from "not found" — a
    # partial CustomerValue payload raises instead of returning None.
    with pytest.raises(OdiValidationError):
        repo.update_customer_outcome("co-1", {"customer_value": {"importance": 99.0}})


def test_delete_customer_outcome_reports_missing_id(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))

    assert repo.delete_customer_outcome("missing") is False


def test_remaining_update_methods_reject_invalid_updates_on_both_backends(tmp_path) -> None:
    repos = (InMemoryRepository(), SQLiteRepository(str(tmp_path / "odi.db")))
    for repo in repos:
        repo.add_job(Job(id="job-1", name="Valid Job"))
        repo.add_step(Step(id="step-1", job_id="job-1", name="Step One", order=1))
        repo.add_outcome(
            Outcome(
                id="outcome-1",
                job_id="job-1",
                statement="Minimize time",
                importance=5.0,
                satisfaction=5.0,
            )
        )
        repo.add_proposal(
            OutcomeProposal(
                id="prop-1",
                evidence_id="ev-1",
                statement="Minimize time",
                direction=Direction.MINIMIZE,
                confidence=0.5,
                rationale="r",
                source_name="src",
            )
        )
        repo.add_extracted_candidate(
            ExtractedCandidate(id="ext-1", quote_id="q-1", statement="stmt")
        )
        repo.add_interview(Interview(id="int-1", title="Interview", participant_label="p"))
        repo.add_outcome_candidate(
            OutcomeCandidate(
                id="oc-1", interview_id="int-1", quote_id="q-1", statement="stmt", confidence=0.5
            )
        )

        cases = [
            (
                lambda repo=repo: repo.update_job("job-1", {"name": "!!SENTINEL-SECRET!!"}),
                "name",
                "SENTINEL",
            ),
            (
                lambda repo=repo: repo.update_step("step-1", {"stage_index": 999}),
                "stage_index",
                "999",
            ),
            (
                lambda repo=repo: repo.update_outcome("outcome-1", {"importance": 999.0}),
                "importance",
                "999",
            ),
            (
                lambda repo=repo: repo.update_proposal("prop-1", {"confidence": 999.0}),
                "confidence",
                "999",
            ),
            (
                lambda repo=repo: repo.update_extracted_candidate("ext-1", {"confidence": 999.0}),
                "confidence",
                "999",
            ),
            (
                lambda repo=repo: repo.update_interview("int-1", {"title": ["SENTINEL-TITLE"]}),
                "title",
                "SENTINEL",
            ),
            (
                lambda repo=repo: repo.update_outcome_candidate("oc-1", {"confidence": 999.0}),
                "confidence",
                "999",
            ),
        ]
        for call, field, sentinel in cases:
            with pytest.raises(OdiValidationError, match=field) as exc_info:
                call()
            assert sentinel not in str(exc_info.value)

        job = repo.get_job("job-1")
        assert job is not None and job.name == "Valid Job"
        outcome = repo.get_outcome("outcome-1")
        assert outcome is not None and outcome.importance == 5.0
        candidate = repo.get_outcome_candidate("oc-1")
        assert candidate is not None and candidate.confidence == 0.5


def test_update_outcome_candidate_preserves_generated_id_on_both_backends(tmp_path) -> None:
    repos = (InMemoryRepository(), SQLiteRepository(str(tmp_path / "odi.db")))
    for repo in repos:
        candidate = OutcomeCandidate(
            interview_id="i1", quote_id="q1", statement="original", confidence=0.5
        )
        repo.add_outcome_candidate(candidate)

        updated = repo.update_outcome_candidate(candidate.id, {"statement": "updated"})

        assert updated is not None and updated.id == candidate.id
        stored = repo.get_outcome_candidate(candidate.id)
        assert stored is not None and stored.statement == "updated"


def test_clear_removes_all_entities_and_events(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))
    repo.add_job(Job(id="job-1", name="Onboard customers"))
    repo.add_customer_outcome(_customer_outcome("job-1"))

    repo.clear()

    assert repo.list_jobs() == []
    assert repo.list_customer_outcomes() == []
    assert repo.store.get_stream() == []


def test_default_path_uses_environment_override(tmp_path, monkeypatch) -> None:
    db_path = tmp_path / "nested" / "odi.db"
    monkeypatch.setenv("AGENTIC_ODI_DB", str(db_path))

    repo = SQLiteRepository()

    assert db_path.exists()
    assert repo.list_jobs() == []


def test_snapshot_ignores_unknown_event_types(tmp_path) -> None:
    db_path = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path)
    repo.store.append("SOMETHING_ELSE", {"id": "x"})

    reloaded = SQLiteRepository(db_path)

    assert reloaded.list_jobs() == []


def test_unknown_event_types_are_logged_once_per_type(tmp_path, caplog) -> None:
    db_path = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path)
    repo.store.append("SOMETHING_ELSE", {"id": "x"})
    repo.store.append("SOMETHING_ELSE", {"id": "y"})
    repo.store.append("FUTURE_THING", {"id": "z"})

    with caplog.at_level(logging.WARNING, logger="agentic_odi_core.sqlite_repository"):
        reloaded = SQLiteRepository(db_path)

    warnings = [
        record for record in caplog.records if record.name == "agentic_odi_core.sqlite_repository"
    ]
    assert len(warnings) == 2
    assert "SOMETHING_ELSE" in warnings[0].getMessage()
    assert "FUTURE_THING" in warnings[1].getMessage()
    assert reloaded.list_jobs() == []


def test_funnel_events_replay_silently_without_warnings(tmp_path, caplog) -> None:
    # FUNNEL_EVENT and FUNNEL_RESET are known non-entity types: replay ignores
    # them by design (the funnel reader reads them from the store), so neither
    # may warn -- `stats reset` writes FUNNEL_RESET, and a warning there would
    # land in that command's output.
    db_path = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path)
    repo.store.append("FUNNEL_EVENT", {"name": "job_created"})
    repo.store.append("FUNNEL_RESET", {})

    with caplog.at_level(logging.WARNING, logger="agentic_odi_core.sqlite_repository"):
        reloaded = SQLiteRepository(db_path)

    assert not [r for r in caplog.records if "FUNNEL_" in r.getMessage()]
    assert reloaded.list_jobs() == []


def test_an_invalid_replayed_update_warns_once_and_keeps_the_old_row(tmp_path, caplog) -> None:
    db_path = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path)
    repo.add_job(Job(id="j1", name="Original"))
    repo.store.append("JOB_UPDATED", {"id": "j1", "updates": {"name": 123}})
    repo.store.append("JOB_UPDATED", {"id": "j1", "updates": {"name": 456}})

    with caplog.at_level(logging.WARNING, logger="agentic_odi_core.sqlite_repository"):
        reloaded = SQLiteRepository(db_path)

    warnings = [
        record for record in caplog.records if record.name == "agentic_odi_core.sqlite_repository"
    ]
    assert len(warnings) == 1
    assert "Job" in warnings[0].getMessage()
    assert "j1" in warnings[0].getMessage()
    job = reloaded.get_job("j1")
    assert job is not None
    assert job.name == "Original"


def test_an_update_for_a_missing_entity_warns_once(tmp_path, caplog) -> None:
    db_path = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path)
    repo.store.append("JOB_UPDATED", {"id": "ghost", "updates": {"name": "Ghost"}})
    repo.store.append("JOB_UPDATED", {"id": "ghost", "updates": {"name": "Ghost2"}})

    with caplog.at_level(logging.WARNING, logger="agentic_odi_core.sqlite_repository"):
        reloaded = SQLiteRepository(db_path)

    warnings = [
        record for record in caplog.records if record.name == "agentic_odi_core.sqlite_repository"
    ]
    assert len(warnings) == 1
    assert "ghost" in warnings[0].getMessage()
    assert reloaded.get_job("ghost") is None


def test_closing_the_store_prevents_further_reads(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))
    repo.store.close()

    with pytest.raises(sqlite3.ProgrammingError):
        repo.store.get_stream()


def _linked_customer_outcome(id: str, job_id: str, step_id: str | None = None) -> CustomerOutcome:
    return CustomerOutcome(
        id=id,
        job_id=job_id,
        step_id=step_id,
        customer_value=CustomerValue(
            direction=Direction.MINIMIZE,
            unit_of_measure="minutes",
            object_of_control="support team",
            statement="Minimize resolution time",
            importance=9.0,
            satisfaction=3.0,
        ),
        business_value=BusinessValue(
            category=BusinessImpactCategory.COST_REDUCTION,
            statement="Reduce support cost",
        ),
    )


def test_round_trips_all_entity_types(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="j1", name="Job", description="d"))
    repo.add_step(Step(id="s1", job_id="j1", name="Step", order=1))
    repo.add_outcome(
        Outcome(
            id="o1",
            job_id="j1",
            step_id="s1",
            statement="Min x",
            importance=8.0,
            satisfaction=4.0,
            opportunity_score=12.0,
        )
    )

    reopened = SQLiteRepository(db_path=db)
    assert reopened.get_job("j1").name == "Job"  # type: ignore[union-attr]
    assert reopened.get_step("s1").order == 1  # type: ignore[union-attr]
    assert reopened.get_outcome("o1").opportunity_score == 12.0  # type: ignore[union-attr]


def test_concurrent_writer_is_visible(tmp_path):
    db = str(tmp_path / "odi.db")
    reader = SQLiteRepository(db_path=db)
    writer = SQLiteRepository(db_path=db)
    writer.add_job(Job(id="j1", name="Job"))
    assert reader.get_job("j1") is not None  # read-through sees the other connection's write


def test_delete_job_cascades_after_reopen(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="j1", name="Job"))
    repo.add_step(Step(id="s1", job_id="j1", name="Step", order=1))
    repo.add_outcome(
        Outcome(
            id="o1", job_id="j1", step_id="s1", statement="Min x", importance=5.0, satisfaction=5.0
        )
    )
    repo.delete_job("j1")

    reopened = SQLiteRepository(db_path=db)
    assert reopened.get_job("j1") is None
    assert reopened.get_step("s1") is None
    assert reopened.get_outcome("o1") is None


def test_update_outcome_persists(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_outcome(
        Outcome(id="o1", job_id="j1", statement="Min x", importance=5.0, satisfaction=5.0)
    )
    repo.update_outcome("o1", {"statement": "Max y", "opportunity_score": 5.0})
    assert SQLiteRepository(db_path=db).get_outcome("o1").statement == "Max y"  # type: ignore[union-attr]


def test_update_job_and_step_merge_or_return_none_when_missing(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="j1", name="Job"))
    repo.add_step(Step(id="s1", job_id="j1", name="Step", order=1))

    updated_job = repo.update_job("j1", {"name": "Renamed"})
    assert updated_job is not None and updated_job.name == "Renamed"
    updated_step = repo.update_step("s1", {"name": "Renamed step"})
    assert updated_step is not None and updated_step.name == "Renamed step"
    assert repo.update_job("nope", {"name": "x"}) is None
    assert repo.update_step("nope", {"name": "x"}) is None

    reopened = SQLiteRepository(db_path=db)
    assert reopened.get_job("j1").name == "Renamed"  # type: ignore[union-attr]
    assert reopened.get_step("s1").name == "Renamed step"  # type: ignore[union-attr]


def test_delete_missing_returns_false_and_cascade_events_replay(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    assert repo.delete_job("nope") is False
    assert repo.delete_step("nope") is False
    assert repo.delete_outcome("nope") is False

    repo.add_job(Job(id="j1", name="Job"))
    repo.add_step(Step(id="s1", job_id="j1", name="Step", order=1))
    repo.add_outcome(
        Outcome(
            id="o1", job_id="j1", step_id="s1", statement="Min x", importance=5.0, satisfaction=5.0
        )
    )
    repo.add_outcome(
        Outcome(id="o2", job_id="j1", statement="Unbound", importance=5.0, satisfaction=5.0)
    )
    assert repo.delete_step("s1") is True
    assert repo.delete_outcome("o2") is True
    assert repo.delete_job("j1") is True
    assert repo.delete_job("j1") is False

    reopened = SQLiteRepository(db_path=db)
    assert reopened.get_step("s1") is None
    assert reopened.get_outcome("o1") is None
    assert reopened.get_outcome("o2") is None
    assert reopened.get_job("j1") is None


def test_read_through_sees_update_and_delete_from_other_connection(tmp_path):
    db = str(tmp_path / "odi.db")
    reader = SQLiteRepository(db_path=db)
    writer = SQLiteRepository(db_path=db)
    writer.add_job(Job(id="j1", name="Job"))
    assert reader.get_job("j1").name == "Job"  # type: ignore[union-attr]

    writer.update_job("j1", {"name": "Renamed"})
    assert reader.get_job("j1").name == "Renamed"  # type: ignore[union-attr]

    writer.delete_job("j1")
    assert reader.get_job("j1") is None
    assert reader.list_jobs() == []


def test_customer_outcome_update_and_delete_persist(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_customer_outcome(_linked_customer_outcome("co1", job_id="j1"))
    updated = repo.update_customer_outcome("co1", {"job_id": "j2"})
    assert updated is not None and updated.job_id == "j2"
    assert repo.update_customer_outcome("nope", {"job_id": "x"}) is None

    other = SQLiteRepository(db_path=db)
    assert other.get_customer_outcome("co1").job_id == "j2"  # type: ignore[union-attr]
    assert other.delete_customer_outcome("co1") is True
    assert other.delete_customer_outcome("co1") is False

    reopened = SQLiteRepository(db_path=db)
    assert reopened.get_customer_outcome("co1") is None


def test_delete_job_cascades_customer_outcomes_after_reopen(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="j1", name="Job"))
    repo.add_step(Step(id="s1", job_id="j1", name="Step", order=1))
    repo.add_customer_outcome(_linked_customer_outcome("co1", job_id="j1", step_id="s1"))
    repo.add_customer_outcome(_linked_customer_outcome("co2", job_id="other"))
    assert repo.delete_job("j1") is True

    reopened = SQLiteRepository(db_path=db)
    assert reopened.get_customer_outcome("co1") is None
    assert reopened.get_customer_outcome("co2") is not None


def _evidence(id: str, **overrides) -> Evidence:
    payload = {
        "id": id,
        "source_name": "gong",
        "source_kind": "mcp",
        "item_type": "resource",
        "name": "feedback",
        "content": "Lost hours on deploy",
    }
    payload.update(overrides)
    return Evidence(**payload)


def test_evidence_round_trips_and_filters(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_evidence(_evidence("e1", job_id="j1", step_id="s1", outcome_id="o1"))
    repo.add_evidence(_evidence("e2", job_id="j1"))

    reopened = SQLiteRepository(db_path=db)
    assert reopened.get_evidence("e1").name == "feedback"  # type: ignore[union-attr]
    assert len(reopened.list_evidence(job_id="j1")) == 2
    assert [item.id for item in reopened.list_evidence(step_id="s1")] == ["e1"]
    assert [item.id for item in reopened.list_evidence(outcome_id="o1")] == ["e1"]
    assert reopened.delete_evidence("e1") is True
    assert reopened.delete_evidence("e1") is False
    assert SQLiteRepository(db_path=db).get_evidence("e1") is None


def test_delete_job_unlinks_evidence_instead_of_deleting(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="j1", name="Job"))
    repo.add_evidence(_evidence("e1", job_id="j1"))
    repo.add_evidence(_evidence("e2", job_id="other"))

    assert repo.delete_job("j1") is True

    reopened = SQLiteRepository(db_path=db)
    #: e1 survives: its job_id is nulled, the row is not destroyed.
    e1 = reopened.get_evidence("e1")
    assert e1 is not None
    assert e1.job_id is None
    assert reopened.get_evidence("e2") is not None


def test_delete_outcome_unlinks_evidence_instead_of_deleting(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_evidence(_evidence("e1", outcome_id="o1"))
    repo.add_evidence(_evidence("e2", outcome_id="o2"))
    repo.add_outcome(
        Outcome(id="o1", job_id="j1", statement="Min x", importance=5.0, satisfaction=5.0)
    )
    repo.add_outcome(
        Outcome(id="o2", job_id="j1", statement="Min y", importance=5.0, satisfaction=5.0)
    )

    assert repo.delete_outcome("o1") is True

    reopened = SQLiteRepository(db_path=db)
    #: e1 survives: outcome_id nulled, e2 untouched.
    assert reopened.get_evidence("e1") is not None
    assert reopened.get_evidence("e1").outcome_id is None  # type: ignore[union-attr]
    assert reopened.get_evidence("e2") is not None


def test_delete_step_unlinks_evidence_instead_of_deleting(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_step(Step(id="s1", job_id="j1", name="Step", order=1))
    repo.add_evidence(_evidence("e1", step_id="s1"))
    repo.add_evidence(_evidence("e2", job_id="j1"))

    assert repo.delete_step("s1") is True

    reopened = SQLiteRepository(db_path=db)
    #: e1 survives: step_id nulled, e2 untouched.
    assert reopened.get_evidence("e1") is not None
    assert reopened.get_evidence("e1").step_id is None  # type: ignore[union-attr]
    assert reopened.get_evidence("e2") is not None


def test_clear_removes_everything(tmp_path):
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="j1", name="Job"))
    repo.clear()

    assert repo.get_job("j1") is None
    assert SQLiteRepository(db_path=db).get_job("j1") is None


def test_the_connection_is_configured_for_concurrent_writers(tmp_path):
    from agentic_odi_core.intent_store import IntentStore

    store = IntentStore(str(tmp_path / "events.db"))
    try:
        assert store.conn.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
        assert store.conn.execute("PRAGMA busy_timeout").fetchone()[0] == 5000
    finally:
        store.close()


def test_concurrent_writers_both_land_even_when_the_lock_is_contended(tmp_path):
    import threading

    db = str(tmp_path / "odi.db")
    writers = [SQLiteRepository(db_path=db) for _ in range(6)]
    failures: list[BaseException] = []
    start = threading.Barrier(len(writers))

    def write(repo: SQLiteRepository, index: int) -> None:
        try:
            start.wait()
            for attempt in range(10):
                repo.add_job(Job(id=f"j{index}-{attempt}", name=f"Job {index}-{attempt}"))
        except BaseException as error:  # noqa: BLE001 - the assertion reports it
            failures.append(error)

    threads = [
        threading.Thread(target=write, args=(repo, index)) for index, repo in enumerate(writers)
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert failures == []
    reopened = SQLiteRepository(db_path=db)
    assert len(reopened.list_jobs()) == 60


def test_reload_keeps_the_snapshot_on_disk(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))
    repo.add_job(Job(id="job-1", name="Job", description=""))

    repo.reload()

    assert [job.id for job in repo.list_jobs()] == ["job-1"]


def test_get_outcomes_ranks_by_opportunity_score(tmp_path) -> None:
    from agentic_odi_core.models import Job, Outcome

    repo = SQLiteRepository(str(tmp_path / "odi.db"))
    repo.add_job(Job(id="job-1", name="Onboard customers"))
    repo.add_outcome(Outcome(id="o-low", job_id="job-1", statement="low", opportunity_score=4.0))
    repo.add_outcome(Outcome(id="o-high", job_id="job-1", statement="high", opportunity_score=15.0))
    repo.add_outcome(Outcome(id="o-none", job_id="job-1", statement="unscored"))

    assert [o.id for o in repo.get_outcomes("job-1")] == ["o-high", "o-low", "o-none"]
    assert [o.id for o in repo.get_outcomes("job-1", sort="insertion")] == [
        "o-low",
        "o-high",
        "o-none",
    ]


def test_close_leaves_no_wal_or_shm_sidecars(tmp_path) -> None:
    db_path = tmp_path / "odi.db"
    repo = SQLiteRepository(str(db_path))
    repo.add_job(Job(id="job-1", name="Onboard customers"))
    assert (tmp_path / "odi.db-wal").exists()

    repo.close()

    assert db_path.exists()
    assert list(tmp_path.glob("odi.db-wal")) == []
    assert list(tmp_path.glob("odi.db-shm")) == []


def test_signals_survive_a_reload_from_the_event_log(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    quiet = Signal(
        id="sig-1",
        kind=SignalKind.JOB_ADDED,
        title='Job added: "Onboard"',
        subject_kind="job",
        subject_id="job-1",
        suppressed=True,
        fingerprint="fp-1",
    )
    loud = Signal(
        id="sig-2",
        kind=SignalKind.OPPORTUNITY_CROSSED,
        title="Opportunity score crossed 10 (up)",
        subject_kind="outcome",
        subject_id="o-1",
        severity="urgent",
        fingerprint="fp-2",
    )
    fresh = Signal(
        id="sig-3",
        kind=SignalKind.EVIDENCE_INGESTED,
        title='Evidence from "gong": call',
        subject_kind="evidence",
        subject_id="e-1",
        fingerprint="fp-3",
    )
    repo.add_signal(quiet)
    repo.add_signal(loud)
    repo.add_signal(fresh)

    assert repo.mark_signal_read("sig-2") is not None

    reopened = SQLiteRepository(db_path=db)
    restored_quiet = reopened.get_signal("sig-1")
    restored_loud = reopened.get_signal("sig-2")
    assert restored_quiet is not None and restored_loud is not None
    assert restored_quiet.created_at == quiet.created_at
    assert restored_quiet.suppressed is True
    assert restored_loud.severity == "urgent"
    assert restored_loud.read_at is not None

    assert [signal.id for signal in reopened.list_signals()] == ["sig-3", "sig-2"]
    assert [signal.id for signal in reopened.list_signals(unread_only=True)] == ["sig-3"]
    assert reopened.count_unread_signals() == 1

    assert reopened.dismiss_signal("sig-3") is not None
    assert reopened.count_unread_signals() == 0

    assert reopened.mark_signal_read("missing") is None
    assert reopened.dismiss_signal("missing") is None


def _write_legacy_outcome(db_path: str, outcome_id: str = "legacy-1") -> None:
    """Append an OUTCOME_CREATED payload shaped before the method field existed."""
    repo = SQLiteRepository(db_path)
    repo.add_job(Job(id="job-1", name="Onboard customers"))
    repo.store.append(
        "OUTCOME_CREATED",
        {
            "id": outcome_id,
            "job_id": "job-1",
            "step_id": None,
            "statement": "Minimize time",
            "importance": 8.0,
            "satisfaction": 6.0,
            "opportunity_score": 10.0,
        },
    )
    repo.close()


def _method_backfill_events(db_path: str) -> list[dict]:
    repo = SQLiteRepository(db_path)
    events = [dict(e) for e in repo.store.get_stream() if e["type"] == "OUTCOME_METHOD_BACKFILLED"]
    repo.close()
    return events


def test_legacy_outcome_reads_back_as_an_estimate(tmp_path) -> None:
    db_path = str(tmp_path / "odi.db")
    _write_legacy_outcome(db_path)

    repo = SQLiteRepository(db_path)
    outcome = repo.get_outcome("legacy-1")
    assert outcome is not None
    assert outcome.score_method == "estimate"
    assert outcome.importance_n is None
    assert outcome.satisfaction_n is None
    repo.close()


def test_method_backfill_is_idempotent_across_restarts(tmp_path) -> None:
    db_path = str(tmp_path / "odi.db")
    _write_legacy_outcome(db_path)

    # Constructing twice must not append a second backfill event.
    assert len(_method_backfill_events(db_path)) == 1
    assert len(_method_backfill_events(db_path)) == 1


def test_method_backfill_does_not_touch_a_new_row(tmp_path) -> None:
    db_path = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path)
    repo.add_job(Job(id="job-1", name="Onboard customers"))
    repo.add_outcome(
        Outcome(
            id="new-1",
            job_id="job-1",
            statement="Minimize time",
            importance=8.0,
            satisfaction=6.0,
            score_method="survey",
            importance_n=40,
            satisfaction_n=40,
        )
    )
    repo.close()

    assert _method_backfill_events(db_path) == []
    reopened = SQLiteRepository(db_path)
    reopened_outcome = reopened.get_outcome("new-1")
    assert reopened_outcome is not None
    assert reopened_outcome.score_method == "survey"
    reopened.close()


def test_method_backfill_preserves_the_original_score(tmp_path) -> None:
    db_path = str(tmp_path / "odi.db")
    _write_legacy_outcome(db_path)

    repo = SQLiteRepository(db_path)
    reloaded = repo.get_outcome("legacy-1")
    assert reloaded is not None
    assert (reloaded.importance, reloaded.satisfaction) == (8.0, 6.0)
    assert reloaded.opportunity_score == 10.0
    repo.close()


def _segment(id: str = "seg-1", confidence: float = 0.75) -> Segment:
    return Segment(
        id=id,
        job_id="job-1",
        name="Platform engineers, gather the current values",
        people="Platform engineers",
        job_statement="Rotate a leaked secret without an outage",
        outcome_ids=["o-1", "o-2"],
        verdict=SegmentVerdict.UNDERSERVED,
        rationale="2 outcomes on the gather step.",
        confidence=confidence,
    )


def _strategy() -> Strategy:
    return Strategy(
        id="st-1",
        kind=StrategyKind.DIFFERENTIATED,
        segment_id="seg-1",
        thesis="Improve the existing product against the gap.",
        bets=["Build against o-1"],
        rejected=[{"kind": "disruptive", "why": "nobody is overserved"}],
    )


def test_segments_and_strategies_survive_a_reload_from_the_event_log(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="job-1", name="Rotate a leaked secret"))
    repo.add_segment(_segment())
    repo.add_strategy(_strategy())

    assert repo.update_segment("seg-1", {"confidence": 0.9}) is not None
    assert repo.update_strategy("st-1", {"thesis": "Revised after the interview."}) is not None

    reopened = SQLiteRepository(db_path=db)
    restored_segment = reopened.get_segment("seg-1")
    restored_strategy = reopened.get_strategy("st-1")
    assert restored_segment is not None and restored_strategy is not None
    assert restored_segment.confidence == 0.9
    assert restored_segment.outcome_ids == ["o-1", "o-2"]
    assert restored_segment.verdict is SegmentVerdict.UNDERSERVED
    assert restored_strategy.thesis == "Revised after the interview."
    assert restored_strategy.rejected == [{"kind": "disruptive", "why": "nobody is overserved"}]
    assert [segment.id for segment in reopened.list_segments()] == ["seg-1"]
    assert reopened.list_segments(job_id="job-2") == []
    assert [strategy.id for strategy in reopened.list_strategies()] == ["st-1"]
    assert reopened.list_strategies(segment_id="other") == []


def test_segments_and_strategies_are_recorded_as_events(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="job-1", name="Rotate a leaked secret"))
    repo.add_segment(_segment())
    repo.add_strategy(_strategy())
    repo.update_segment("seg-1", {"confidence": 0.9})

    assert [event["type"] for event in repo.store.get_stream()] == [
        "JOB_CREATED",
        "SEGMENT_CREATED",
        "STRATEGY_CREATED",
        "SEGMENT_UPDATED",
    ]


def test_a_segment_update_for_an_unknown_id_is_not_recorded(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)

    assert repo.update_segment("missing", {"confidence": 0.5}) is None
    assert repo.update_strategy("missing", {"thesis": "Nothing"}) is None
    assert repo.get_segment("missing") is None
    assert repo.get_strategy("missing") is None


def test_opening_a_store_with_an_unscored_outcome_records_nothing(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="job-1", name="Rotate a leaked secret"))
    repo.add_outcome(
        Outcome(id="o-1", job_id="job-1", statement="Rotate secrets without a runbook")
    )

    opened = SQLiteRepository(db_path=db)

    assert [event["type"] for event in opened.store.get_stream()] == [
        "JOB_CREATED",
        "OUTCOME_CREATED",
    ]


def test_an_unscored_outcome_stays_unscored_through_a_reopen(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="job-1", name="Rotate a leaked secret"))
    repo.add_outcome(
        Outcome(id="o-1", job_id="job-1", statement="Rotate secrets without a runbook")
    )

    reopened = SQLiteRepository(db_path=db)
    outcome = reopened.get_outcome("o-1")

    assert outcome is not None
    assert outcome.importance is None
    assert outcome.satisfaction is None
    assert outcome.opportunity_score is None


def test_last_event_id_is_zero_before_any_write(tmp_path) -> None:
    repo = SQLiteRepository(db_path=str(tmp_path / "odi.db"))

    assert repo.last_event_id() == 0
    repo.close()


def test_last_event_id_is_the_rowid_of_the_event_just_appended(tmp_path) -> None:
    repo = SQLiteRepository(db_path=str(tmp_path / "odi.db"))
    repo.add_job(Job(id="j1", name="Job"))
    after_job = repo.last_event_id()
    repo.add_step(Step(id="s1", job_id="j1", name="Step", order=1))
    after_step = repo.last_event_id()

    assert [event["id"] for event in repo.store.get_stream()][-1] == after_step
    assert after_step == after_job + 1

    repo.update_step("missing", {"name": "Prepare"})
    assert repo.last_event_id() == after_step
    repo.close()


def _link(
    link_id: str = "link-1",
    *,
    source_id: str = "evidence-1",
    target_id: str = "outcome-1",
) -> Link:
    return Link(
        id=link_id,
        source_type="evidence",
        source_id=source_id,
        target_type="outcome",
        target_id=target_id,
        relationship_type=RelationshipType.EVIDENCE_FOR,
    )


def test_add_get_and_list_a_link_round_trips(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))
    link = _link()

    assert repo.add_link(link) == link
    assert repo.get_link("link-1") == link
    assert [item.id for item in repo.list_links(source_id="evidence-1")] == ["link-1"]
    repo.close()


def test_links_survive_a_reload(tmp_path) -> None:
    db_path = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path)
    link = _link()
    repo.add_link(link)
    repo.close()

    reloaded = SQLiteRepository(db_path)
    assert reloaded.get_link("link-1") == link
    reloaded.close()


def test_adding_the_same_link_twice_raises_conflict(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))
    repo.add_link(_link("link-1"))

    with pytest.raises(ConflictError):
        repo.add_link(_link("link-2"))
    repo.close()


def test_removing_a_link_reports_whether_it_existed(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))
    repo.add_link(_link())

    assert repo.remove_link("link-1") is True
    assert repo.get_link("link-1") is None
    assert repo.remove_link("link-1") is False
    repo.close()


def test_a_concurrent_duplicate_link_is_rejected(tmp_path, monkeypatch) -> None:
    import threading
    import time

    from agentic_odi_core.intent_store import IntentStore

    # Widen the window between the duplicate check and the append so the test
    # would catch a regression to a check that is not atomic with the write.
    real_append = IntentStore.append

    def slow_append(self, *args, **kwargs):
        time.sleep(0.02)
        return real_append(self, *args, **kwargs)

    monkeypatch.setattr(IntentStore, "append", slow_append)

    db_path = str(tmp_path / "odi.db")
    repos = [SQLiteRepository(db_path) for _ in range(6)]
    barrier = threading.Barrier(len(repos))
    outcomes: list[str] = []

    def worker(repo: SQLiteRepository) -> None:
        try:
            barrier.wait()
            repo.add_link(_link("link-race"))
            outcomes.append("added")
        except ConflictError:
            outcomes.append("conflict")

    threads = [threading.Thread(target=worker, args=(repo,)) for repo in repos]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert outcomes.count("added") == 1
    assert outcomes.count("conflict") == len(repos) - 1
    reopened = SQLiteRepository(db_path)
    assert len(reopened.list_links()) == 1
    for repo in repos:
        repo.close()
    reopened.close()


def _candidate(id: str = "cand-1") -> CandidateSolution:
    return CandidateSolution(
        id=id,
        title="Guided setup checklist",
        hypothesis="A checklist will reduce the time to first value.",
        outcome_ids=["o-1", "o-2"],
        strategy_path=StrategyKind.DIFFERENTIATED,
        evidence_ids=["e-1"],
    )


def test_candidates_survive_a_reload_from_the_event_log(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="job-1", name="Rotate a leaked secret"))
    repo.add_candidate(_candidate())

    assert repo.update_candidate("cand-1", {"status": "accepted"}) is not None

    reopened = SQLiteRepository(db_path=db)
    restored = reopened.get_candidate("cand-1")
    assert restored is not None
    assert restored.title == "Guided setup checklist"
    assert restored.hypothesis == "A checklist will reduce the time to first value."
    assert restored.outcome_ids == ["o-1", "o-2"]
    assert restored.status is CandidateStatus.ACCEPTED
    assert restored.strategy_path is StrategyKind.DIFFERENTIATED
    assert restored.evidence_ids == ["e-1"]
    assert [candidate.id for candidate in reopened.list_candidates()] == ["cand-1"]
    assert reopened.get_candidate("missing") is None


def test_transaction_rolls_back_events_and_restores_the_projection(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="job-1", name="Onboard customers"))

    with pytest.raises(RuntimeError):
        with repo.transaction():
            repo.add_job(Job(id="job-2", name="Onboard partners"))
            raise RuntimeError("the second write failed")

    assert repo.get_job("job-2") is None
    assert [job.id for job in repo.list_jobs()] == ["job-1"]
    reopened = SQLiteRepository(db_path=db)
    assert [job.id for job in reopened.list_jobs()] == ["job-1"]


def test_nested_transactions_do_not_deadlock_and_roll_back_cleanly(tmp_path) -> None:
    repo = SQLiteRepository(db_path=str(tmp_path / "odi.db"))

    with repo.transaction():
        repo.add_job(Job(id="job-1", name="Onboard customers"))
        with pytest.raises(RuntimeError):
            with repo.transaction():
                repo.add_job(Job(id="job-2", name="Onboard partners"))
                raise RuntimeError("the nested write failed")
        repo.add_job(Job(id="job-3", name="Onboard suppliers"))

    assert [job.id for job in repo.list_jobs()] == ["job-1", "job-3"]


def test_clear_inside_transaction_rolls_back_on_error(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    repo = SQLiteRepository(db_path=db)
    repo.add_job(Job(id="job-1", name="Onboard customers"))

    with pytest.raises(RuntimeError):
        with repo.transaction():
            repo.clear()
            assert repo.list_jobs() == []
            raise RuntimeError("abort clear")

    assert repo.store.conn.in_transaction is False
    assert [job.id for job in repo.list_jobs()] == ["job-1"]
    reopened = SQLiteRepository(db_path=db)
    assert [job.id for job in reopened.list_jobs()] == ["job-1"]


def test_in_memory_transaction_rolls_back_in_place_mutations_and_logs_only_class(
    caplog: pytest.LogCaptureFixture,
) -> None:
    repo = InMemoryRepository()
    signal = Signal(
        id="sig-1",
        kind=SignalKind.OUTCOME_SCORED,
        title="Outcome scored",
        subject_kind="outcome",
        subject_id="out-1",
        fingerprint="fp-1",
    )
    repo.add_signal(signal)
    repo.add_interview(
        Interview(
            id="int-1", job_id="job-1", title="Customer call", participant_label="Participant 1"
        )
    )
    repo.add_evidence(
        Evidence(
            id="ev-1",
            source_kind="interview",
            source_name="call",
            name="quote",
            content="took too long",
            raw={"interview_id": "int-1", "quote_id": "q-1"},
        )
    )
    caplog.set_level(logging.WARNING, logger="agentic_odi_core.repository")

    with pytest.raises(OdiValidationError):
        with repo.transaction():
            repo.mark_signal_read("sig-1")
            repo.dismiss_signal("sig-1")
            repo.delete_interview("int-1")
            raise OdiValidationError("respondent 'alice@example.com' already answered")

    restored_signal = repo.get_signal("sig-1")
    assert restored_signal is not None
    assert restored_signal.read_at is None
    assert restored_signal.dismissed_at is None
    assert repo.get_interview("int-1") is not None
    restored_evidence = repo.get_evidence("ev-1")
    assert restored_evidence is not None
    assert restored_evidence.raw["quote_id"] == "q-1"
    assert len(caplog.records) == 1
    assert "ValidationError" in caplog.records[0].getMessage()
    assert "alice@example.com" not in caplog.records[0].getMessage()
    assert caplog.records[0].exc_info is None


def test_sqlite_transaction_rollback_logs_only_class_without_message(
    tmp_path, caplog: pytest.LogCaptureFixture
) -> None:
    repo = SQLiteRepository(db_path=str(tmp_path / "odi.db"))
    caplog.set_level(logging.WARNING, logger="agentic_odi_core.sqlite_repository")

    with pytest.raises(OdiValidationError):
        with repo.transaction():
            repo.add_job(Job(id="job-1", name="Onboard customers"))
            raise OdiValidationError("respondent 'alice@example.com' already answered")

    assert repo.list_jobs() == []
    assert len(caplog.records) == 1
    assert "ValidationError" in caplog.records[0].getMessage()
    assert "alice@example.com" not in caplog.records[0].getMessage()
    assert caplog.records[0].exc_info is None


def test_blank_db_path_is_refused() -> None:
    with pytest.raises(OdiValidationError, match="blank"):
        SQLiteRepository("")
    with pytest.raises(OdiValidationError, match="blank"):
        SQLiteRepository("   ")
