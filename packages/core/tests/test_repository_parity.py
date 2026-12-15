"""InMemory and SQLite repositories must not diverge (#1420).

One contract, both backends: an invalid update raises and spends no event
id; deleting a job or step cascades identically — including the rows that
used to leak (score snapshots and links) — and a corrupt historical update
replays with a logged warning instead of a silent pass.
"""

from __future__ import annotations

import logging

import pytest
from agentic_odi_core.errors import ValidationError as OdiValidationError
from agentic_odi_core.models import (
    Bet,
    BusinessImpactCategory,
    BusinessValue,
    CustomerOutcome,
    CustomerValue,
    Decision,
    Direction,
    EntityType,
    ExtractedCandidate,
    Job,
    Link,
    Outcome,
    RelationshipType,
    ScoreSnapshot,
    Segment,
    Step,
    Strategy,
    StrategyKind,
    SurveyInputSet,
)
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.sqlite_repository import SQLiteRepository


@pytest.fixture(params=["memory", "sqlite"])
def repo(request, tmp_path):
    if request.param == "memory":
        return InMemoryRepository()
    return SQLiteRepository(tmp_path / "odi.db")


def _seed(repo):
    job = repo.add_job(Job(name="Pass on life lessons"))
    step = repo.add_step(Step(job_id=job.id, name="Define", order=1))
    outcome = repo.add_outcome(
        Outcome(job_id=job.id, step_id=step.id, statement="Minimize the time to plan a lesson")
    )
    repo.add_score_snapshot(ScoreSnapshot(outcome_id=outcome.id))
    repo.add_extracted_candidate(
        ExtractedCandidate(
            quote_id="q-1",
            statement="I plan lessons on Sunday nights",
            job_id=job.id,
            step_id=step.id,
            outcome_id=outcome.id,
        )
    )
    decision = repo.add_decision(
        Decision(
            job_id=job.id,
            chosen_outcome_ids=[outcome.id],
            rationale="Highest opportunity",
            decided_by="pm",
            decided_at="2026-01-01T00:00:00Z",
        )
    )
    repo.add_bet(
        Bet(
            decision_id=decision.id,
            outcome_id=outcome.id,
            hypothesis="A planner lifts completion",
            baseline=1.0,
            target=2.0,
            measure_by="2026-06-01",
        )
    )
    repo.add_survey_input_set(
        SurveyInputSet(outcome_id=outcome.id, job_id=job.id, input_ref="survey-1")
    )
    repo.add_link(
        Link(
            source_type=EntityType.OUTCOME,
            source_id=outcome.id,
            target_type=EntityType.JOB,
            target_id=job.id,
            relationship_type=RelationshipType.OUTCOME_OF,
        )
    )
    return job, step, outcome


def test_invalid_job_update_raises_without_advancing_the_revision(repo) -> None:
    job, _step, _outcome = _seed(repo)
    before = repo.last_event_id()

    with pytest.raises(OdiValidationError):
        repo.update_job(job.id, {"name": 12345})

    assert repo.last_event_id() == before
    assert repo.get_job(job.id).name == "Pass on life lessons"


def test_invalid_customer_outcome_update_raises_without_advancing_the_revision(repo) -> None:
    job, _step, _outcome = _seed(repo)
    outcome = repo.add_customer_outcome(
        CustomerOutcome(
            job_id=job.id,
            customer_value=CustomerValue(
                direction=Direction.MINIMIZE,
                unit_of_measure="minutes",
                object_of_control="time to plan a lesson",
                statement="Minimize the time it takes to plan a lesson",
                importance=8.0,
                satisfaction=4.0,
            ),
            business_value=BusinessValue(
                category=BusinessImpactCategory.COST_REDUCTION,
                statement="Reduce support cost",
            ),
        )
    )
    before = repo.last_event_id()

    with pytest.raises(OdiValidationError):
        repo.update_customer_outcome(outcome.id, {"customer_value": "banana"})

    assert repo.last_event_id() == before


def test_delete_job_cascades_identically(repo) -> None:
    job, step, outcome = _seed(repo)

    assert repo.delete_job(job.id) is True

    assert repo.get_job(job.id) is None
    assert repo.get_step(step.id) is None
    assert repo.get_outcome(outcome.id) is None
    assert repo.score_snapshots == []
    assert repo.extracted_candidates == {}
    assert repo.decisions == {}
    assert repo.bets == {}
    assert repo.survey_input_sets == {}
    assert repo.links == {}


def test_delete_step_cascades_identically(repo) -> None:
    job, step, outcome = _seed(repo)

    assert repo.delete_step(step.id) is True

    assert repo.get_job(job.id) is not None
    assert repo.get_outcome(outcome.id) is None
    assert repo.score_snapshots == []
    assert repo.extracted_candidates == {}
    # The PR decision itself is history: it survives, referencing the deleted
    # outcome, so review can report it orphaned — but its bets cascade.
    assert len(repo.decisions) == 1
    assert repo.bets == {}
    assert repo.survey_input_sets == {}
    assert repo.links == {}


def test_delete_outcome_drops_its_links(repo) -> None:
    _job, _step, outcome = _seed(repo)

    assert repo.delete_outcome(outcome.id) is True

    assert repo.links == {}
    assert repo.score_snapshots == []


def test_delete_job_matches_links_by_entity_type_and_id(repo) -> None:
    repo.add_job(Job(id="shared", name="Shared job"))
    repo.add_job(Job(id="keep", name="Kept job"))
    step_keep = repo.add_step(Step(id="keep-step", job_id="keep", name="Define", order=1))
    repo.add_outcome(
        Outcome(
            id="shared",
            job_id="keep",
            step_id=step_keep.id,
            statement="Minimize the time to plan a lesson",
        )
    )
    surviving = repo.add_link(
        Link(
            source_type=EntityType.OUTCOME,
            source_id="shared",
            target_type=EntityType.JOB,
            target_id="keep",
            relationship_type=RelationshipType.OUTCOME_OF,
        )
    )
    removed = repo.add_link(
        Link(
            source_type=EntityType.JOB,
            source_id="shared",
            target_type=EntityType.JOB,
            target_id="keep",
            relationship_type=RelationshipType.RELATES_TO,
        )
    )

    assert repo.delete_job("shared") is True

    assert repo.get_link(removed.id) is None
    assert repo.get_link(surviving.id) is not None


def test_invalid_segment_and_strategy_updates_raise_without_advancing_revision(repo) -> None:
    segment = repo.add_segment(
        Segment(
            name="Ops",
            people="Platform engineers",
            job_statement="Rotate secrets",
            rationale="High volume",
            confidence=0.8,
        )
    )
    strategy = repo.add_strategy(
        Strategy(
            kind=StrategyKind.DIFFERENTIATED,
            segment_id=segment.id,
            thesis="Automate rotation",
        )
    )
    before = repo.last_event_id()

    with pytest.raises(OdiValidationError):
        repo.update_segment(segment.id, {"confidence": 2.0})
    assert repo.last_event_id() == before
    assert repo.get_segment(segment.id).confidence == 0.8

    with pytest.raises(OdiValidationError):
        repo.update_strategy(strategy.id, {"kind": "not-a-kind"})
    assert repo.last_event_id() == before
    assert repo.get_strategy(strategy.id).kind == StrategyKind.DIFFERENTIATED

    updated_segment = repo.update_segment(segment.id, {"confidence": 0.9})
    assert updated_segment is not None and updated_segment.confidence == 0.9
    assert repo.last_event_id() == before + 1

    updated_strategy = repo.update_strategy(strategy.id, {"kind": StrategyKind.DISRUPTIVE})
    assert updated_strategy is not None and updated_strategy.kind == StrategyKind.DISRUPTIVE
    assert repo.last_event_id() == before + 2


def test_corrupt_sqlite_update_event_replays_with_a_warning(tmp_path, caplog) -> None:
    repo = SQLiteRepository(tmp_path / "odi.db")
    job = repo.add_job(Job(name="Pass on life lessons"))
    repo.store.append(
        "JOB_UPDATED",
        {"id": job.id, "updates": {"name": 12345}},
    )

    with caplog.at_level(logging.WARNING):
        repo.reload()

    assert "dropping replayed Job update" in caplog.text
    job_after = repo.get_job(job.id)
    assert job_after is not None
    assert job_after.name == "Pass on life lessons"
