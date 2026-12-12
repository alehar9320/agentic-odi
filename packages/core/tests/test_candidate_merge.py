"""Duplicate candidates are suggested, then absorbed into one accepted outcome."""

from __future__ import annotations

import pytest
from agentic_odi_core.errors import ValidationError
from agentic_odi_core.extraction import FixtureExtractor, Proposal
from agentic_odi_core.models import CandidateStatus
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.services import (
    CandidateNotFoundError,
    ODIService,
    OutcomeNotFoundError,
    QuoteNotFoundError,
)

VALID = "Minimize the time it takes to onboard a new customer when they sign up."
PARAPHRASE = "Minimize the time it takes to onboard a new customer when signing up."
QUOTES = (
    "Setup takes forever when a new hire starts.",
    "Onboarding a new customer takes days.",
)


def _setup(statements: tuple[str, ...] = (VALID, PARAPHRASE)):
    repo = InMemoryRepository()
    service = ODIService(repo)
    job = service.add_job("Onboard customers")
    interview = service.add_interview(title="T", participant_label="Ana", job_id=job.id)
    candidates = []
    for index, statement in enumerate(statements):
        quote = service.add_quote(interview.id, QUOTES[index % len(QUOTES)])
        extractor = FixtureExtractor({quote.text: [Proposal(statement=statement, confidence=0.5)]})
        candidates.extend(service.extract_candidates(quote.id, extractor))
    return repo, service, job, interview, candidates


def test_a_suggestion_groups_paraphrases_without_writing() -> None:
    repo, service, _, _, candidates = _setup()
    before = {candidate.id: candidate.model_dump() for candidate in candidates}

    groups = service.suggest_duplicate_groups()

    assert groups == [sorted(candidate.id for candidate in candidates)]
    assert {candidate.id: candidate.model_dump() for candidate in candidates} == before
    assert all(candidate.status is CandidateStatus.PROPOSED for candidate in candidates)


def test_a_lone_candidate_is_not_suggested() -> None:
    _, service, _, _, _ = _setup(statements=(VALID,))
    assert service.suggest_duplicate_groups() == []


def test_only_proposed_candidates_are_compared() -> None:
    repo, service, _, _, candidates = _setup()
    repo.update_outcome_candidate(
        candidates[1].id, {"status": CandidateStatus.REJECTED, "decision_reason": "not a need"}
    )
    assert service.suggest_duplicate_groups() == []


def test_merging_absorbs_each_quote_as_evidence_on_one_outcome() -> None:
    repo, service, job, _, candidates = _setup()
    target = service.add_outcome(job.id, VALID, importance=9.0, satisfaction=4.0)

    outcome, evidence, merged = service.merge_candidates(
        target.id, [candidate.id for candidate in candidates]
    )

    assert outcome.id == target.id
    assert len(repo.outcomes) == 1
    assert len(evidence) == 2
    assert {row.content for row in evidence} == set(QUOTES)
    assert all(row.outcome_id == target.id for row in evidence)
    assert [candidate.status for candidate in merged] == [CandidateStatus.MERGED] * 2
    assert all(candidate.merged_into == target.id for candidate in merged)
    assert repo.get_outcome_candidate(candidates[0].id).outcome_id is None


def test_five_paraphrases_become_five_evidence_links_on_one_outcome() -> None:
    # The plan's acceptance case: five paraphrases of one need merge into a
    # single outcome with five distinct evidence links and no second outcome.
    repo = InMemoryRepository()
    service = ODIService(repo)
    job = service.add_job("Onboard customers")
    interview = service.add_interview(title="T", participant_label="Ana", job_id=job.id)
    statements = (
        VALID,
        PARAPHRASE,
        "Minimize the time it takes to onboard a customer when they sign up.",
        "Minimize the time taken to onboard a new customer when they sign up.",
        "Minimize the time it takes to onboard new customers when they sign up.",
    )
    quotes = (
        "Setup takes forever when a new hire starts.",
        "Onboarding a new customer takes days.",
        "Signing a customer up is slow.",
        "The first week on the product is a slog.",
        "Getting a customer live takes too long.",
    )
    candidates = []
    for statement, text in zip(statements, quotes, strict=True):
        quote = service.add_quote(interview.id, text)
        extractor = FixtureExtractor({quote.text: [Proposal(statement=statement, confidence=0.5)]})
        candidates.extend(service.extract_candidates(quote.id, extractor))

    assert len(service.suggest_duplicate_groups()) == 1

    target = service.add_outcome(job.id, VALID, importance=9.0, satisfaction=4.0)
    outcome, evidence, merged = service.merge_candidates(
        target.id, [candidate.id for candidate in candidates]
    )

    assert outcome.id == target.id
    assert len(repo.outcomes) == 1
    assert len(evidence) == 5
    assert {row.content for row in evidence} == set(quotes)
    assert len(repo.list_evidence(outcome_id=target.id)) == 5
    assert all(candidate.status is CandidateStatus.MERGED for candidate in merged)


def test_repeating_a_merge_changes_nothing() -> None:
    repo, service, job, _, candidates = _setup()
    target = service.add_outcome(job.id, VALID, importance=9.0, satisfaction=4.0)
    ids = [candidate.id for candidate in candidates]
    service.merge_candidates(target.id, ids)

    outcome, evidence, merged = service.merge_candidates(target.id, ids)

    assert outcome.id == target.id
    assert evidence == []
    assert merged == []
    assert len(repo.list_evidence(outcome_id=target.id)) == 2


def test_a_candidate_cannot_be_the_merge_target() -> None:
    _, service, _, _, candidates = _setup()
    with pytest.raises(ValidationError, match="candidate, not an outcome"):
        service.merge_candidates(candidates[0].id, [candidates[1].id])


def test_an_unknown_target_is_reported_as_a_missing_outcome() -> None:
    _, service, _, _, candidates = _setup()
    with pytest.raises(OutcomeNotFoundError):
        service.merge_candidates("missing-outcome", [candidates[0].id])


def test_an_unknown_source_is_refused_before_anything_is_written() -> None:
    repo, service, job, _, candidates = _setup()
    target = service.add_outcome(job.id, VALID, importance=9.0, satisfaction=4.0)

    with pytest.raises(CandidateNotFoundError):
        service.merge_candidates(target.id, [candidates[0].id, "missing-candidate"])

    assert repo.list_evidence(outcome_id=target.id) == []
    assert repo.get_outcome_candidate(candidates[0].id).status is CandidateStatus.PROPOSED


def test_a_source_from_another_job_is_refused() -> None:
    repo, service, job, _, candidates = _setup()
    other_job = service.add_job("Retain customers")
    other_outcome = service.add_outcome(
        other_job.id, VALID, importance=9.0, satisfaction=4.0, validate_statement=False
    )

    with pytest.raises(ValidationError, match="belongs to job"):
        service.merge_candidates(other_outcome.id, [candidates[0].id])

    assert repo.get_outcome_candidate(candidates[0].id).status is CandidateStatus.PROPOSED


def test_a_part_way_write_failure_rolls_back(monkeypatch: pytest.MonkeyPatch) -> None:
    repo, service, job, _, candidates = _setup()
    target = service.add_outcome(job.id, VALID, importance=9.0, satisfaction=4.0)
    real_update = repo.update_outcome_candidate
    calls = {"merged": 0}

    def flaky(candidate_id: str, updates: dict) -> object:
        if updates.get("status") is CandidateStatus.MERGED:
            calls["merged"] += 1
            if calls["merged"] == 2:
                raise RuntimeError("store failed")
        return real_update(candidate_id, updates)

    monkeypatch.setattr(repo, "update_outcome_candidate", flaky)

    with pytest.raises(RuntimeError, match="store failed"):
        service.merge_candidates(target.id, [candidate.id for candidate in candidates])

    assert repo.list_evidence(outcome_id=target.id) == []
    assert all(
        repo.get_outcome_candidate(candidate.id).status is CandidateStatus.PROPOSED
        for candidate in candidates
    )


def test_a_missing_quote_is_reported(monkeypatch: pytest.MonkeyPatch) -> None:
    repo, service, job, _, candidates = _setup()
    target = service.add_outcome(job.id, VALID, importance=9.0, satisfaction=4.0)
    monkeypatch.setattr(repo, "get_quote", lambda quote_id: None)

    with pytest.raises(QuoteNotFoundError):
        service.merge_candidates(target.id, [candidates[0].id])

    assert repo.list_evidence(outcome_id=target.id) == []
    assert repo.get_outcome_candidate(candidates[0].id).status is CandidateStatus.PROPOSED
