"""Parity tests: InMemory and SQLite repositories must agree.

The two stores back the same services, so an update that is rejected or a
delete that cascades must behave identically in both. Each test runs against
both implementations through the ``repo`` fixture.
"""

from __future__ import annotations

import pytest
from agentic_odi_core.errors import ValidationError as OdiValidationError
from agentic_odi_core.models import (
    Bet,
    EntityType,
    Job,
    Link,
    Outcome,
    RelationshipType,
    ScoreSnapshot,
    Step,
)
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.sqlite_repository import SQLiteRepository


@pytest.fixture(params=["memory", "sqlite"])
def repo(request, tmp_path):
    if request.param == "memory":
        return InMemoryRepository()
    return SQLiteRepository(str(tmp_path / "odi.db"))


def _job() -> Job:
    return Job(id="job-1", name="Onboard customers")


def _step() -> Step:
    return Step(id="step-1", job_id="job-1", name="Prepare", order=1)


def _outcome() -> Outcome:
    return Outcome(
        id="out-1", job_id="job-1", step_id="step-1", statement="Minimize onboarding time"
    )


def _link(
    link_id: str, source_type: EntityType, source_id: str, target_type: EntityType, target_id: str
) -> Link:
    return Link(
        id=link_id,
        source_type=source_type,
        source_id=source_id,
        target_type=target_type,
        target_id=target_id,
        relationship_type=RelationshipType.RELATES_TO,
    )


def test_invalid_update_raises_and_does_not_advance_revision(repo) -> None:
    repo.add_job(_job())
    before = repo.last_input_event_id()

    with pytest.raises(OdiValidationError):
        repo.update_job("job-1", {"name": ""})

    assert repo.last_input_event_id() == before
    assert repo.get_job("job-1").name == "Onboard customers"


def test_delete_job_drops_links_to_removed_entities(repo) -> None:
    repo.add_job(_job())
    repo.add_step(_step())
    repo.add_outcome(_outcome())
    repo.add_link(_link("link-1", EntityType.JOB, "job-1", EntityType.OUTCOME, "out-1"))
    repo.add_link(_link("link-2", EntityType.OUTCOME, "out-1", EntityType.STEP, "step-1"))

    assert repo.delete_job("job-1") is True

    assert repo.get_link("link-1") is None
    assert repo.get_link("link-2") is None


def test_delete_step_drops_links_to_removed_outcome(repo) -> None:
    repo.add_job(_job())
    repo.add_step(_step())
    repo.add_outcome(_outcome())
    repo.add_link(_link("link-1", EntityType.STEP, "step-1", EntityType.OUTCOME, "out-1"))

    assert repo.delete_step("step-1") is True

    assert repo.get_link("link-1") is None


def test_delete_step_drops_what_depended_on_the_removed_outcome(repo) -> None:
    """A removed outcome takes its bets and score history with it, in both stores."""
    repo.add_job(_job())
    repo.add_step(_step())
    repo.add_outcome(_outcome())
    repo.add_score_snapshot(
        ScoreSnapshot(id="snap-1", outcome_id="out-1", importance=9.0, satisfaction=2.0)
    )
    repo.add_bet(
        Bet(
            id="bet-1",
            decision_id="dec-1",
            outcome_id="out-1",
            hypothesis="Deploys get faster",
            baseline=12.0,
            target=16.0,
            measure_by="2026-04-01",
        )
    )

    assert repo.delete_step("step-1") is True

    assert repo.list_score_snapshots("out-1") == []
    assert repo.get_bet("bet-1") is None
