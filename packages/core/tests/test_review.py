"""Tests for A5 — accepting, rejecting and merging a proposed outcome."""

from __future__ import annotations

import asyncio

import pytest
from agentic_odi_core.errors import StoreError, ValidationError
from agentic_odi_core.evaluation import OutcomeStatementError
from agentic_odi_core.models import CandidateStatus, ExtractedCandidate
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.sqlite_repository import SQLiteRepository
from agentic_odi_core.review import (
    CandidateAlreadyDecidedError,
    CandidateNotFoundError,
    accept_candidate,
    merge_candidate,
    reject_candidate,
)
from agentic_odi_core.services import JobNotFoundError, ODIService, OutcomeNotFoundError
from agentic_odi_core.spine_extraction import (
    FixtureStatementExtractor,
    Proposal,
    extract_candidates,
)

VALID = "Minimize the time it takes to onboard a new customer when they sign up."


def _candidate(repo, job_id: str = "job"):
    extractor = FixtureStatementExtractor([Proposal(statement=VALID)])
    candidates = asyncio.run(
        extract_candidates(repo, extractor, quote_id="q1", quote="x", job_id=job_id)
    )
    return candidates[0]


def _setup():
    repo = InMemoryRepository()
    service = ODIService(repo)
    job = service.add_job("Onboard customers")
    return repo, service, job


def test_accepting_creates_exactly_one_outcome_and_links_it() -> None:
    repo, service, job = _setup()
    candidate = _candidate(repo, job.id)
    outcome = accept_candidate(service, repo, candidate.id, importance=9.0, satisfaction=4.0)
    assert len(repo.outcomes) == 1
    refreshed = repo.get_extracted_candidate(candidate.id)
    assert refreshed.status is CandidateStatus.ACCEPTED
    assert refreshed.outcome_id == outcome.id
    assert outcome.statement == VALID
    assert outcome.opportunity_score == 14.0


def test_accepting_with_edited_statement_validates_it() -> None:
    repo, service, job = _setup()
    candidate = _candidate(repo, job.id)
    with pytest.raises(OutcomeStatementError):
        accept_candidate(
            service, repo, candidate.id, statement="This is bad.", importance=5.0, satisfaction=5.0
        )
    assert repo.outcomes == {}
    assert repo.get_extracted_candidate(candidate.id).status is CandidateStatus.PROPOSED


def test_rejecting_requires_a_non_empty_reason() -> None:
    repo, service, job = _setup()
    candidate = _candidate(repo, job.id)
    with pytest.raises(ValidationError):
        reject_candidate(repo, candidate.id, reason="   ")
    assert repo.get_extracted_candidate(candidate.id).status is CandidateStatus.PROPOSED


def test_rejecting_keeps_the_candidate_and_reason() -> None:
    repo, service, job = _setup()
    candidate = _candidate(repo, job.id)
    updated = reject_candidate(repo, candidate.id, reason="duplicate")
    assert updated.status is CandidateStatus.REJECTED
    assert updated.rejection_reason == "duplicate"
    assert repo.get_extracted_candidate(candidate.id) is not None


def test_merging_creates_no_outcome_and_links_target() -> None:
    repo, service, job = _setup()
    candidate = _candidate(repo, job.id)
    target = service.add_outcome(job.id, VALID, importance=8.0, satisfaction=3.0)
    before = len(repo.outcomes)
    merged = merge_candidate(repo, candidate.id, merged_into=target.id)
    assert len(repo.outcomes) == before
    assert merged.status is CandidateStatus.MERGED
    assert merged.merged_into == target.id


def test_merging_into_unknown_outcome_is_refused() -> None:
    repo, service, job = _setup()
    candidate = _candidate(repo, job.id)
    with pytest.raises(OutcomeNotFoundError):
        merge_candidate(repo, candidate.id, merged_into="nope")
    assert repo.get_extracted_candidate(candidate.id).status is CandidateStatus.PROPOSED


def test_unknown_candidate_is_refused() -> None:
    repo, service, job = _setup()
    with pytest.raises(CandidateNotFoundError):
        reject_candidate(repo, "nope", reason="x")


def test_a_decided_candidate_cannot_be_decided_again() -> None:
    repo, service, job = _setup()
    candidate = _candidate(repo, job.id)
    accept_candidate(service, repo, candidate.id, importance=9.0, satisfaction=4.0)
    with pytest.raises(CandidateAlreadyDecidedError):
        reject_candidate(repo, candidate.id, reason="changed my mind")


def test_candidate_without_job_is_refused() -> None:
    repo = InMemoryRepository()
    service = ODIService(repo)
    extractor = FixtureStatementExtractor([Proposal(statement=VALID)])
    candidates = asyncio.run(
        extract_candidates(repo, extractor, quote_id="q1", quote="x", job_id="ghost")
    )
    with pytest.raises(JobNotFoundError):
        accept_candidate(service, repo, candidates[0].id, importance=5.0, satisfaction=5.0)


def test_router_drives_three_decisions_and_asserts_the_store() -> None:
    """Three decisions through the state machine, asserting the resulting store."""
    repo, service, job = _setup()
    extractor = FixtureStatementExtractor(
        [
            Proposal(
                statement="Minimize the time it takes to onboard a new customer when they sign up."
            ),
            Proposal(statement="Minimize the cost of onboarding a customer when they sign up."),
            Proposal(statement="Maximize the number of errors a customer hits when they sign up."),
        ]
    )
    candidates = asyncio.run(
        extract_candidates(repo, extractor, quote_id="q1", quote="x", job_id=job.id)
    )
    accepted = accept_candidate(service, repo, candidates[0].id, importance=9.0, satisfaction=4.0)
    reject_candidate(repo, candidates[1].id, reason="covered by the first")
    merge_candidate(repo, candidates[2].id, merged_into=accepted.id)

    assert len(repo.outcomes) == 1
    statuses = {c.id: c.status for c in repo.list_extracted_candidates(quote_id="q1")}
    assert statuses[candidates[0].id] is CandidateStatus.ACCEPTED
    assert statuses[candidates[1].id] is CandidateStatus.REJECTED
    assert statuses[candidates[2].id] is CandidateStatus.MERGED
    assert repo.list_extracted_candidates(status=CandidateStatus.PROPOSED) == []


def _fail_next_flip(repo, *, mode: str = "raise"):
    """Make the next candidate-status flip fail once, then delegate normally.

    Patches the conditional transition when the repo offers one, else the
    unconditional update the pre-fix accept path used.
    """
    name = (
        "update_extracted_candidate_if_status"
        if hasattr(repo, "update_extracted_candidate_if_status")
        else "update_extracted_candidate"
    )
    original = getattr(repo, name)
    state = {"done": False}

    def flaky(candidate_id, *args, **kwargs):
        if not state["done"]:
            state["done"] = True
            if mode == "raise":
                raise RuntimeError("store locked at flip")
            return None
        return original(candidate_id, *args, **kwargs)

    setattr(repo, name, flaky)
    return original


def test_acceptance_rolls_back_outcome_and_evidence_when_flip_raises() -> None:
    repo, service, job = _setup()
    candidate = _candidate(repo, job.id)
    _fail_next_flip(repo, mode="raise")

    with pytest.raises(RuntimeError, match="store locked"):
        accept_candidate(service, repo, candidate.id, importance=9.0, satisfaction=4.0)

    assert repo.outcomes == {}
    assert repo.evidence == {}
    refreshed = repo.get_extracted_candidate(candidate.id)
    assert refreshed.status is CandidateStatus.PROPOSED
    assert refreshed.outcome_id is None

    outcome = accept_candidate(service, repo, candidate.id, importance=9.0, satisfaction=4.0)
    assert len(repo.outcomes) == 1
    assert repo.get_extracted_candidate(candidate.id).status is CandidateStatus.ACCEPTED
    linked = [e for e in repo.evidence.values() if e.outcome_id == outcome.id]
    assert len(linked) == 1


def test_acceptance_rolls_back_when_flip_returns_none() -> None:
    repo, service, job = _setup()
    candidate = _candidate(repo, job.id)
    _fail_next_flip(repo, mode="none")

    with pytest.raises(StoreError):
        accept_candidate(service, repo, candidate.id, importance=9.0, satisfaction=4.0)

    assert repo.outcomes == {}
    assert repo.evidence == {}
    refreshed = repo.get_extracted_candidate(candidate.id)
    assert refreshed.status is CandidateStatus.PROPOSED
    assert refreshed.outcome_id is None


def test_conditional_transition_requires_the_expected_status(tmp_path) -> None:
    repos = (InMemoryRepository(), SQLiteRepository(str(tmp_path / "odi.db")))
    for repo in repos:
        repo.add_extracted_candidate(
            ExtractedCandidate(
                id="ext-1",
                quote_id="q1",
                statement=VALID,
                status=CandidateStatus.PROPOSED,
            )
        )

        missed = repo.update_extracted_candidate_if_status(
            "ext-1",
            CandidateStatus.ACCEPTED,
            {"status": CandidateStatus.REJECTED.value},
        )
        assert missed is None
        stored = repo.get_extracted_candidate("ext-1")
        assert stored is not None and stored.status is CandidateStatus.PROPOSED

        applied = repo.update_extracted_candidate_if_status(
            "ext-1",
            CandidateStatus.PROPOSED,
            {"status": CandidateStatus.ACCEPTED.value, "outcome_id": "o-1"},
        )
        assert applied is not None and applied.status is CandidateStatus.ACCEPTED
