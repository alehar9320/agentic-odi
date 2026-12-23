"""Pin the decision review contract (C8/ALH-39).

Readiness choices pinned here (the increment's blockers):

* **Five states, not three.** Each chosen outcome is ``improved``, ``degraded``,
  ``no_evidence``, the literal ``no change``, or ``orphaned``.
* **Direction is satisfaction's.** Opportunity direction is not satisfaction
  direction, so a satisfaction rise of 2.1 reports ``+2.1`` and ``improved``.
* **The baseline is never after ``decided_at``.** With no snapshot at or before
  the decision there is nothing to compare against: ``no_evidence``, never
  ``no change``.
* **A missing measurement stays unknown**, never "moved".
* **An outcome deleted since the decision is ``orphaned``**, not a crash.
* **Days elapsed uses a fixed clock**: ``today`` is always supplied.
* **A review writes nothing.** The store is byte-identical after a review,
  including for a superseded decision.
"""

from __future__ import annotations

import asyncio
import threading
from datetime import date

import pytest
from agentic_odi_core.decision_review import (
    NO_CHANGE,
    NO_EVIDENCE,
    ORPHANED,
    review_decision,
)
from agentic_odi_core.errors import StoreError, ValidationError
from agentic_odi_core.evaluation import OutcomeStatementError
from agentic_odi_core.models import (
    CandidateStatus,
    Decision,
    ExtractedCandidate,
    Outcome,
    ScoreSnapshot,
)
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.review import (
    CandidateAlreadyDecidedError,
    CandidateNotFoundError,
    accept_candidate,
    merge_candidate,
    reject_candidate,
)
from agentic_odi_core.services import (
    DecisionNotFoundError,
    JobNotFoundError,
    ODIService,
    OutcomeNotFoundError,
)
from agentic_odi_core.spine_extraction import (
    FixtureStatementExtractor,
    Proposal,
    extract_candidates,
)
from agentic_odi_core.sqlite_repository import SQLiteRepository

VALID = "Minimize the time it takes to onboard a new customer when they sign up."


@pytest.fixture()
def service() -> ODIService:
    return ODIService(InMemoryRepository())


def _scored(
    service: ODIService, job_id: str, statement: str, importance: float, satisfaction: float
):
    return service.add_outcome(
        job_id,
        statement,
        importance,
        satisfaction,
        at="2026-01-01T00:00:00Z",
    )


def test_a_satisfaction_rise_of_2_1_reports_plus_2_1(service) -> None:
    job = service.add_job("Publish a plugin")
    outcome = _scored(
        service,
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
    )
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="Publishing speed blocks every release.",
        decided_by="alex",
        decided_at="2026-01-15T00:00:00Z",
    )
    service.update_outcome(outcome.id, {"satisfaction": 5.1}, at="2026-03-01T00:00:00Z")

    review = service.review_decision(decision.id, today=date(2026, 4, 1))
    (only,) = review.outcomes
    assert only.state == "improved"
    assert only.satisfaction_change == pytest.approx(2.1)


def test_no_movement_is_reported_as_no_change(service) -> None:
    job = service.add_job("Publish a plugin")
    outcome = _scored(
        service,
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
    )
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="Blocks every release.",
        decided_by="alex",
        decided_at="2026-01-15T00:00:00Z",
    )
    service.update_outcome(
        outcome.id,
        {"statement": "Minimize the time it takes to publish a plugin when a release is ready"},
        at="2026-03-01T00:00:00Z",
    )

    review = service.review_decision(decision.id, today=date(2026, 4, 1))
    (only,) = review.outcomes
    assert only.state == NO_CHANGE
    assert only.satisfaction_change == 0.0


def test_a_deleted_outcome_is_orphaned_not_a_crash(service) -> None:
    job = service.add_job("Publish a plugin")
    outcome = _scored(
        service,
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
    )
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="Blocks every release.",
        decided_by="alex",
        decided_at="2026-01-15T00:00:00Z",
    )
    service.delete_outcome(outcome.id)

    review = service.review_decision(decision.id, today=date(2026, 4, 1))
    (only,) = review.outcomes
    assert only.state == ORPHANED
    assert only.statement is None


def test_missing_measurement_is_no_evidence_never_no_change(service) -> None:
    """A chosen outcome whose only snapshot is after the decision cannot be
    compared: it is no evidence, not a standstill."""
    job = service.add_job("Publish a plugin")
    outcome = _scored(
        service,
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
    )
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="Blocks every release.",
        decided_by="alex",
        decided_at="2026-01-15T00:00:00Z",
    )
    # Drop the snapshot at the decision moment, leaving only a later one.
    repo = service.repo
    assert isinstance(repo, InMemoryRepository)
    repo.score_snapshots = [s for s in repo.score_snapshots if s.at != "2026-01-01T00:00:00Z"]

    review = service.review_decision(decision.id, today=date(2026, 4, 1))
    (only,) = review.outcomes
    assert only.state == NO_EVIDENCE


def test_no_snapshot_since_the_decision_is_no_evidence_never_no_change(service) -> None:
    """A baseline snapshot alone proves nothing about movement since."""
    job = service.add_job("Publish a plugin")
    outcome = _scored(
        service,
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
    )
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="Blocks every release.",
        decided_by="alex",
        decided_at="2026-01-15T00:00:00Z",
    )

    review = service.review_decision(decision.id, today=date(2026, 4, 1))
    (only,) = review.outcomes
    assert only.state == NO_EVIDENCE


def test_the_baseline_is_never_after_decided_at(service) -> None:
    """A snapshot taken after the decision is not the "then" side of then-vs-now."""
    job = service.add_job("Publish a plugin")
    outcome = _scored(
        service,
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
    )
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="Blocks every release.",
        decided_by="alex",
        decided_at="2026-01-15T00:00:00Z",
    )
    # A big rise recorded *after* the decision, plus a smaller later rise.
    service.update_outcome(outcome.id, {"satisfaction": 9.0}, at="2026-02-01T00:00:00Z")
    service.update_outcome(outcome.id, {"satisfaction": 9.5}, at="2026-03-01T00:00:00Z")

    review = service.review_decision(decision.id, today=date(2026, 4, 1))
    (only,) = review.outcomes
    # Measured from the 3.0 recorded before the decision, not from the 9.0 after it.
    assert only.satisfaction_change == pytest.approx(6.5)


def test_days_elapsed_uses_the_supplied_clock(service) -> None:
    job = service.add_job("Publish a plugin")
    outcome = _scored(
        service,
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
    )
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="Blocks every release.",
        decided_by="alex",
        decided_at="2026-01-01T00:00:00Z",
    )
    review = service.review_decision(decision.id, today=date(2026, 1, 11))
    assert review.days_elapsed == 10
    assert review.stale is False

    stale = service.review_decision(decision.id, today=date(2026, 6, 1))
    assert stale.days_elapsed == 151
    assert stale.stale is True


def test_a_review_writes_nothing(service) -> None:
    job = service.add_job("Publish a plugin")
    outcome = _scored(
        service,
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
    )
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="Blocks every release.",
        decided_by="alex",
        decided_at="2026-01-15T00:00:00Z",
    )
    repo = service.repo
    assert isinstance(repo, InMemoryRepository)
    before = (dict(repo.outcomes), list(repo.score_snapshots), list(repo.decisions.values()))

    service.review_decision(decision.id, today=date(2026, 4, 1))

    after = (dict(repo.outcomes), list(repo.score_snapshots), list(repo.decisions.values()))
    assert after == before


def test_a_superseded_decision_reviews_the_same(service) -> None:
    job = service.add_job("Publish a plugin")
    outcome = _scored(
        service,
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
    )
    first = service.record_decision(
        job.id,
        [outcome.id],
        rationale="First.",
        decided_by="alex",
        decided_at="2026-01-15T00:00:00Z",
    )
    service.record_decision(
        job.id,
        [outcome.id],
        rationale="Second.",
        decided_by="alex",
        decided_at="2026-02-15T00:00:00Z",
        supersedes=first.id,
    )
    service.update_outcome(outcome.id, {"satisfaction": 4.0}, at="2026-03-01T00:00:00Z")

    review = service.review_decision(first.id, today=date(2026, 4, 1))
    (only,) = review.outcomes
    assert only.satisfaction_change == pytest.approx(1.0)


def test_unknown_decision_is_refused(service) -> None:
    with pytest.raises(DecisionNotFoundError):
        service.review_decision("nope", today=date(2026, 4, 1))


def test_review_pure_function_covers_all_five_states() -> None:
    decision = Decision(
        id="d1",
        job_id="j1",
        chosen_outcome_ids=["o1", "o2", "o3", "o4", "missing"],
        rationale="All five.",
        decided_by="alex",
        decided_at="2026-01-01T00:00:00Z",
    )

    class _Outcome:
        def __init__(self, oid: str, statement: str) -> None:
            self.id = oid
            self.statement = statement

    outcomes = [_Outcome(f"o{i}", f"Outcome {i}") for i in range(1, 5)]
    snapshots = [
        ScoreSnapshot(outcome_id="o1", at="2025-12-01T00:00:00Z", satisfaction=2.0),
        ScoreSnapshot(outcome_id="o1", at="2026-03-01T00:00:00Z", satisfaction=4.0),
        ScoreSnapshot(outcome_id="o2", at="2025-12-01T00:00:00Z", satisfaction=5.0),
        ScoreSnapshot(outcome_id="o2", at="2026-03-01T00:00:00Z", satisfaction=3.0),
        ScoreSnapshot(outcome_id="o3", at="2025-12-01T00:00:00Z", satisfaction=4.0),
        ScoreSnapshot(outcome_id="o3", at="2026-03-01T00:00:00Z", satisfaction=4.0),
        # o4 has no snapshot at or before the decision.
        ScoreSnapshot(outcome_id="o4", at="2026-02-01T00:00:00Z", satisfaction=6.0),
    ]

    review = review_decision(decision, outcomes, snapshots, today=date(2026, 4, 1))
    states = [o.state for o in review.outcomes]
    assert states == ["improved", "degraded", NO_CHANGE, NO_EVIDENCE, ORPHANED]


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


def test_list_extracted_candidates_filters_by_interview() -> None:
    repo, _service, job = _setup()
    repo.add_extracted_candidate(
        ExtractedCandidate(
            quote_id="q-a",
            quote_text="text q-a",
            interview_id="IV-A",
            job_id=job.id,
            statement="Minimize the time to do x",
        )
    )
    repo.add_extracted_candidate(
        ExtractedCandidate(
            quote_id="q-b",
            quote_text="text q-b",
            interview_id="IV-B",
            job_id=job.id,
            statement="Minimize the time to do x",
        )
    )

    assert [
        c.quote_id for c in repo.list_extracted_candidates(interview_id="IV-A", job_id=job.id)
    ] == ["q-a"]
    assert repo.list_extracted_candidates(quote_id="q-a", interview_id="IV-B") == []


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


def _backend_setup(tmp_path, backend: str):
    repo = (
        InMemoryRepository() if backend == "memory" else SQLiteRepository(str(tmp_path / "odi.db"))
    )
    service = ODIService(repo)
    job = service.add_job("Onboard customers")
    return repo, service, job


def _store_summary(repo, job_id: str):
    return (
        [outcome.id for outcome in repo.get_outcomes(job_id)],
        [evidence.id for evidence in repo.list_evidence()],
        [snapshot.id for snapshot in repo.list_score_snapshots()],
        [signal.id for signal in repo.list_signals(limit=100)],
        repo.last_event_id(),
    )


@pytest.mark.parametrize("backend", ["memory", "sqlite"])
def test_acceptance_rolls_back_outcome_and_evidence_when_flip_raises(
    tmp_path, backend: str
) -> None:
    repo, service, job = _backend_setup(tmp_path, backend)
    candidate = _candidate(repo, job.id)
    before = _store_summary(repo, job.id)
    _fail_next_flip(repo, mode="raise")

    with pytest.raises(RuntimeError, match="store locked"):
        accept_candidate(service, repo, candidate.id, importance=9.0, satisfaction=4.0)

    assert _store_summary(repo, job.id) == before
    refreshed = repo.get_extracted_candidate(candidate.id)
    assert refreshed.status is CandidateStatus.PROPOSED
    assert refreshed.outcome_id is None

    outcome = accept_candidate(service, repo, candidate.id, importance=9.0, satisfaction=4.0)
    assert len(repo.get_outcomes(job.id)) == 1
    assert repo.get_extracted_candidate(candidate.id).status is CandidateStatus.ACCEPTED
    linked = [e for e in repo.list_evidence() if e.outcome_id == outcome.id]
    assert len(linked) == 1


@pytest.mark.parametrize("backend", ["memory", "sqlite"])
def test_acceptance_rolls_back_when_flip_returns_none(tmp_path, backend: str) -> None:
    repo, service, job = _backend_setup(tmp_path, backend)
    candidate = _candidate(repo, job.id)
    before = _store_summary(repo, job.id)
    _fail_next_flip(repo, mode="none")

    with pytest.raises(StoreError):
        accept_candidate(service, repo, candidate.id, importance=9.0, satisfaction=4.0)

    assert _store_summary(repo, job.id) == before
    refreshed = repo.get_extracted_candidate(candidate.id)
    assert refreshed.status is CandidateStatus.PROPOSED
    assert refreshed.outcome_id is None


@pytest.mark.parametrize("backend", ["memory", "sqlite"])
def test_acceptance_rollback_does_not_need_compensating_deletes(
    tmp_path, backend: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo, service, job = _backend_setup(tmp_path, backend)
    candidate = _candidate(repo, job.id)
    before = _store_summary(repo, job.id)
    _fail_next_flip(repo, mode="raise")

    def unavailable(*args: object, **kwargs: object) -> None:
        raise RuntimeError("compensating delete failed")

    monkeypatch.setattr(repo, "delete_evidence", unavailable)
    monkeypatch.setattr(repo, "delete_outcome", unavailable)

    with pytest.raises(RuntimeError, match="store locked"):
        accept_candidate(service, repo, candidate.id, importance=9.0, satisfaction=4.0)

    assert _store_summary(repo, job.id) == before
    refreshed = repo.get_extracted_candidate(candidate.id)
    assert refreshed.status is CandidateStatus.PROPOSED
    assert refreshed.outcome_id is None


@pytest.mark.parametrize("backend", ["memory", "sqlite"])
def test_concurrent_acceptance_decides_the_candidate_once(tmp_path, backend: str) -> None:
    repos: list[InMemoryRepository | SQLiteRepository]
    if backend == "memory":
        shared = InMemoryRepository()
        repos = [shared, shared]
    else:
        db_path = str(tmp_path / "odi.db")
        repos = [SQLiteRepository(db_path), SQLiteRepository(db_path)]
    services = [ODIService(repo) for repo in repos]
    job = services[0].add_job("Onboard customers")
    candidate = _candidate(repos[0], job.id)
    barrier = threading.Barrier(len(repos))
    outcomes: list[Outcome] = []
    already_decided: list[CandidateAlreadyDecidedError] = []

    def worker(index: int) -> None:
        barrier.wait(timeout=10)
        try:
            outcomes.append(
                accept_candidate(
                    services[index], repos[index], candidate.id, importance=9.0, satisfaction=4.0
                )
            )
        except CandidateAlreadyDecidedError as exc:
            already_decided.append(exc)

    threads = [threading.Thread(target=worker, args=(index,)) for index in range(len(repos))]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=20)

    assert [thread.is_alive() for thread in threads] == [False, False]
    assert len(outcomes) == 1
    assert len(already_decided) == 1
    winner = outcomes[0]
    assert len(repos[0].get_outcomes(job.id)) == 1
    assert len(repos[0].list_evidence()) == 1
    stored = repos[0].get_extracted_candidate(candidate.id)
    assert stored is not None and stored.status is CandidateStatus.ACCEPTED
    assert stored.outcome_id == winner.id
    if backend == "sqlite":
        for repo in repos:
            repo.close()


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
