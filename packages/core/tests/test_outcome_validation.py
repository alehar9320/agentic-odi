"""The outcome statement guard is enforced when an outcome is captured."""

from __future__ import annotations

import pytest
from agentic_odi_core.models import ClaimCheck, Outcome
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.services import ClaimCheckError, InvalidOutcomeStatementError, ODIService


@pytest.fixture
def service() -> ODIService:
    return ODIService(InMemoryRepository())


def test_add_outcome_rejects_a_vague_statement_with_its_issues(
    service: ODIService,
) -> None:
    job = service.add_job("Onboard customers")

    with pytest.raises(InvalidOutcomeStatementError) as raised:
        service.add_outcome(job.id, "Make it faster", importance=8.0, satisfaction=4.0)

    assert raised.value.issues
    assert any("Minimize" in issue or "Maximize" in issue for issue in raised.value.issues)
    assert service.get_outcomes(job.id) == []


def test_add_outcome_accepts_a_well_formed_statement(service: ODIService) -> None:
    job = service.add_job("Onboard customers")

    outcome = service.add_outcome(
        job.id,
        "Minimize the time it takes to onboard a customer when they sign up.",
        importance=8.0,
        satisfaction=4.0,
    )

    assert outcome.statement.startswith("Minimize the time")
    assert service.get_outcomes(job.id) == [outcome]


def test_update_outcome_refuses_blank_claim_check_answers(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time it takes to onboard a customer when they sign up.",
        importance=8.0,
        satisfaction=4.0,
    )

    with pytest.raises(ClaimCheckError, match="blank"):
        service.update_outcome(
            outcome.id,
            {"claim_check": {"asked": ["How often?"], "answers": ["   "]}},
        )

    stored = service.get_outcome(outcome.id)
    assert stored is not None and stored.claim_check is None


def test_a_row_stored_with_a_blank_answer_stays_editable(service: ODIService) -> None:
    #: A row written before the update-path guard can carry a blank answer. It
    #: must still accept an unrelated fix, or the one row that needs correcting
    #: becomes the one row nobody can correct.
    job = service.add_job("Onboard customers")
    legacy = service.repo.add_outcome(
        Outcome(
            job_id=job.id,
            statement="Minimize the time it takes to onboard a customer when they sign up.",
            claim_check=ClaimCheck(asked=["How often?"], answers=["   "]),
        )
    )

    rescored = service.update_outcome(legacy.id, {"importance": 9.0})
    assert rescored.importance == 9.0

    updated = service.update_outcome(
        legacy.id,
        {"claim_check": {"asked": ["How often?"], "answers": ["every week"]}},
    )

    assert updated.claim_check is not None and updated.claim_check.verified is True


def test_claim_check_with_only_blank_answers_is_not_verified() -> None:
    check = ClaimCheck(asked=["How often?"], answers=["   "])

    assert check.verified is False


def test_seeded_data_can_opt_out_of_the_statement_guard(service: ODIService) -> None:
    job = service.add_job("Onboard customers")

    outcome = service.add_outcome(
        job.id,
        "Make it faster",
        importance=8.0,
        satisfaction=4.0,
        validate_statement=False,
    )

    assert outcome.statement == "Make it faster"
