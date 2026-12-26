"""Tests for the Stage 5 and Stage 6 service surface."""

from __future__ import annotations

import pytest
from agentic_odi_core import (
    InMemoryRepository,
    JobNotFoundError,
    NoStrategyEvidenceError,
    ODIService,
    Segment,
    SegmentNotFoundError,
    SegmentVerdict,
    StrategyKind,
)
from agentic_odi_core.errors import ValidationError


def _segment(job_id: str, outcome_ids: list[str]) -> Segment:
    return Segment(
        job_id=job_id,
        outcome_ids=outcome_ids,
        name="Platform engineers, gather the values",
        people="Platform engineers",
        job_statement="Rotate a leaked secret without an outage",
        rationale="2 outcomes on the gather step.",
        confidence=0.75,
    )


@pytest.fixture
def service() -> ODIService:
    return ODIService(InMemoryRepository())


@pytest.fixture
def seeded(service: ODIService) -> tuple[ODIService, str]:
    job = service.add_job("Rotate a leaked secret")
    step = service.add_step(job.id, "Gather the current values", order=1, allow_empty_job_map=True)
    service.add_outcome(
        job.id,
        statement="Minimize the time it takes to rotate the secret when it leaks",
        importance=9,
        satisfaction=2,
        step_id=step.id,
    )
    service.add_outcome(
        job.id,
        statement="Minimize the number of missed values after rotation",
        importance=8,
        satisfaction=3,
        step_id=step.id,
    )
    verify = service.add_step(job.id, "Verify the new value", order=2, allow_empty_job_map=True)
    service.add_outcome(
        job.id,
        statement="Minimize the time it takes to verify the new value when deploying",
        importance=5,
        satisfaction=5,
        step_id=verify.id,
    )
    return service, job.id


def test_segment_market_clusters_and_persists(seeded: tuple[ODIService, str]) -> None:
    service, job_id = seeded

    segments = service.segment_market()

    assert len(segments) == 1
    assert segments[0].verdict is SegmentVerdict.UNDERSERVED
    assert service.list_segments() == segments
    assert service.list_segments(job_id=job_id) == segments


def test_segment_market_scopes_to_one_job(seeded: tuple[ODIService, str]) -> None:
    service, job_id = seeded
    other = service.add_job("Answer a security questionnaire")

    assert [s.job_id for s in service.segment_market(job_id=other.id)] == []
    assert [s.job_id for s in service.segment_market(job_id=job_id)] == [job_id]


def test_segment_market_rejects_a_job_that_is_not_stored(service: ODIService) -> None:
    with pytest.raises(JobNotFoundError):
        service.segment_market(job_id="nope")


def test_re_running_segmentation_updates_the_segment_not_duplicates_it(
    seeded: tuple[ODIService, str],
) -> None:
    service, _ = seeded

    first = service.segment_market()
    second = service.segment_market()

    assert [s.id for s in second] == [s.id for s in first]
    assert len(service.list_segments()) == 1


def test_a_segment_of_one_is_refused_as_a_hypothesis(seeded: tuple[ODIService, str]) -> None:
    service, job_id = seeded
    outcome = service.add_outcome(
        job_id,
        statement="Minimize the time it takes to verify the value when deploying",
        importance=6,
        satisfaction=6,
    )

    with pytest.raises(ValidationError, match="at least 2 outcomes"):
        service.save_segment(_segment(job_id, [outcome.id]))


def test_a_segment_may_only_cite_outcomes_the_store_has(seeded: tuple[ODIService, str]) -> None:
    service, job_id = seeded
    existing = service.segment_market()[0].outcome_ids

    with pytest.raises(ValidationError, match="do not exist"):
        service.save_segment(_segment(job_id, [*existing, "ghost"]))


def test_propose_strategy_persists_the_recommendation(seeded: tuple[ODIService, str]) -> None:
    service, _ = seeded
    service.segment_market()

    strategy = service.propose_strategy()

    assert strategy.kind is StrategyKind.DIFFERENTIATED
    assert len(strategy.rejected) == 2
    assert service.get_strategy() == strategy
    assert service.list_strategies(segment_id=strategy.segment_id) == [strategy]


def test_re_proposing_updates_the_same_strategy_record(seeded: tuple[ODIService, str]) -> None:
    service, _ = seeded
    service.segment_market()

    first = service.propose_strategy()
    second = service.propose_strategy()

    assert first.id == second.id
    assert len(service.list_strategies()) == 1


def test_propose_strategy_refuses_to_invent_a_bet(seeded: tuple[ODIService, str]) -> None:
    service, _ = seeded

    with pytest.raises(NoStrategyEvidenceError, match="No path is supported yet"):
        service.propose_strategy()


def test_propose_strategy_names_the_segments_it_used(seeded: tuple[ODIService, str]) -> None:
    service, _ = seeded
    segment = service.segment_market()[0]

    strategy = service.propose_strategy(segment_ids=[segment.id])

    assert strategy.segment_id == segment.id


def test_an_unknown_segment_id_is_an_error_not_a_smaller_scope(
    seeded: tuple[ODIService, str],
) -> None:
    service, _ = seeded
    service.segment_market()

    with pytest.raises(SegmentNotFoundError):
        service.propose_strategy(segment_ids=["ghost"])


def test_a_strategy_without_its_rejections_is_refused(seeded: tuple[ODIService, str]) -> None:
    service, _ = seeded
    service.segment_market()
    strategy = service.propose_strategy()
    bare = strategy.model_copy(update={"rejected": []})

    with pytest.raises(ValidationError, match="not a recommendation"):
        service.save_strategy(bare)


def test_the_unclustered_bucket_is_reported(seeded: tuple[ODIService, str]) -> None:
    service, _ = seeded
    lone = service.add_outcome(
        service.get_jobs()[0].id,
        statement="Minimize the number of outages when verifying the value",
        importance=7,
        satisfaction=2,
    )

    service.segment_market()
    unclustered = [outcome.id for outcome in service.unclustered_outcomes()]

    assert lone.id in unclustered
    clustered = service.list_segments()[0].outcome_ids
    assert not set(clustered) & set(unclustered)


def test_segments_and_strategy_reach_the_signals_feed(seeded: tuple[ODIService, str]) -> None:
    service, _ = seeded
    service.segment_market()
    service.propose_strategy()

    kinds = {signal.kind.value for signal in service.repo.signals.values()}

    assert {"segment_identified", "strategy_proposed"} <= kinds
    underserved = next(
        signal
        for signal in service.repo.signals.values()
        if signal.kind.value == "segment_identified"
    )
    assert underserved.severity == "notice"


def test_an_unscored_outcome_leaves_its_segment_without_a_verdict() -> None:
    service = ODIService(InMemoryRepository())
    job = service.add_job("Rotate a leaked secret")
    step = service.add_step(job.id, "Gather the current values", order=1, allow_empty_job_map=True)
    service.add_outcome(
        job.id,
        statement="Minimize the time it takes to rotate the secret when it leaks",
        importance=9,
        satisfaction=2,
        step_id=step.id,
    )
    service.add_outcome(
        job.id,
        statement="Minimize the number of missed values after rotation",
        step_id=step.id,
    )

    segments = service.segment_market()

    assert len(segments) == 1
    assert segments[0].verdict is None


def test_a_freshly_derived_segment_reads_as_current(
    seeded: tuple[ODIService, str],
) -> None:
    service, _ = seeded

    segment = service.segment_market()[0]

    assert segment.computed_at_event_id is not None
    assert segment.stale is False


def test_a_segment_goes_stale_when_an_outcome_is_rescored(
    seeded: tuple[ODIService, str],
) -> None:
    service, job_id = seeded
    segment = service.segment_market()[0]

    service.update_outcome(service.get_outcomes(job_id)[0].id, {"satisfaction": 8})

    assert service.get_segment(segment.id).stale is True


def test_re_deriving_from_the_current_store_reads_as_current_again(
    seeded: tuple[ODIService, str],
) -> None:
    service, job_id = seeded
    service.segment_market()
    service.update_outcome(service.get_outcomes(job_id)[0].id, {"satisfaction": 8})

    re_derived = service.segment_market()[0]

    assert re_derived.stale is False


def test_a_segment_derived_before_the_stamp_existed_reads_as_stale() -> None:
    """An unstamped artifact is unknown, and unknown must not read as current."""
    service = ODIService(InMemoryRepository())
    job = service.add_job("Rotate a leaked secret")
    step = service.add_step(job.id, "Gather the current values", order=1, allow_empty_job_map=True)
    for statement in (
        "Minimize the time it takes to rotate the secret when it leaks",
        "Minimize the number of missed values after rotation",
    ):
        service.add_outcome(
            job.id, statement=statement, importance=9, satisfaction=2, step_id=step.id
        )
    segment = service.save_segment(_segment(job.id, [o.id for o in service.get_outcomes(job.id)]))

    assert segment.computed_at_event_id is None
    assert segment.stale is True


def test_staleness_is_never_written_back_to_the_store(
    seeded: tuple[ODIService, str],
) -> None:
    service, job_id = seeded
    segment = service.segment_market()[0]

    service.update_outcome(service.get_outcomes(job_id)[0].id, {"satisfaction": 8})
    assert service.get_segment(segment.id).stale is True

    stored = service.repo.get_segment(segment.id)
    assert stored is not None
    assert stored.stale is None


def test_a_freshly_proposed_strategy_reads_as_current(
    seeded: tuple[ODIService, str],
) -> None:
    service, _ = seeded
    service.segment_market()

    strategy = service.propose_strategy()

    assert strategy.computed_at_event_id is not None
    assert strategy.stale is False


def test_a_strategy_goes_stale_when_an_outcome_is_rescored(
    seeded: tuple[ODIService, str],
) -> None:
    service, job_id = seeded
    service.segment_market()
    service.propose_strategy()

    service.update_outcome(service.get_outcomes(job_id)[0].id, {"satisfaction": 8})

    stale_strategy = service.get_strategy()
    assert stale_strategy is not None
    assert stale_strategy.stale is True


def test_propose_strategy_refuses_a_stale_segment_instead_of_laundering_it_fresh(
    seeded: tuple[ODIService, str],
) -> None:
    service, _ = seeded
    segment = service.segment_market()[0]
    for outcome_id in segment.outcome_ids:
        service.update_outcome(outcome_id, {"satisfaction": 9})

    assert service.get_segment(segment.id).stale is True
    with pytest.raises(NoStrategyEvidenceError, match="stale"):
        service.propose_strategy()
    assert service.get_strategy() is None


def test_propose_strategy_refuses_an_explicitly_requested_stale_segment(
    seeded: tuple[ODIService, str],
) -> None:
    service, _ = seeded
    segment = service.segment_market()[0]
    # One segment outcome is rescored served; the other still scores underserved,
    # so the builder alone would still return a fresh-looking differentiated bet.
    service.update_outcome(segment.outcome_ids[0], {"satisfaction": 8})

    assert service.get_segment(segment.id).stale is True
    with pytest.raises(NoStrategyEvidenceError, match="stale"):
        service.propose_strategy(segment_ids=[segment.id])
    assert service.get_strategy() is None


def test_propose_strategy_refuses_a_stale_overserved_segment() -> None:
    service = ODIService(InMemoryRepository())
    job = service.add_job("Rotate a leaked secret")
    step = service.add_step(job.id, "Gather the current values", order=1, allow_empty_job_map=True)
    heavy = service.add_outcome(
        job.id,
        statement="Minimize the time it takes to rotate the secret when it leaks",
        importance=9,
        satisfaction=9,
        step_id=step.id,
    )
    service.add_outcome(
        job.id,
        statement="Minimize the number of missed values after rotation",
        importance=4,
        satisfaction=8,
        step_id=step.id,
    )
    segment = service.segment_market()[0]
    assert segment.verdict is SegmentVerdict.OVERSERVED

    service.update_outcome(heavy.id, {"satisfaction": 1})

    assert service.get_segment(segment.id).stale is True
    with pytest.raises(NoStrategyEvidenceError, match="stale"):
        service.propose_strategy()
    assert service.get_strategy() is None


def test_proposing_again_after_re_segmenting_uses_the_current_verdict(
    seeded: tuple[ODIService, str],
) -> None:
    service, _ = seeded
    segment = service.segment_market()[0]
    for outcome_id in segment.outcome_ids:
        service.update_outcome(outcome_id, {"satisfaction": 9})

    service.segment_market()
    strategy = service.propose_strategy()

    assert strategy.kind is StrategyKind.DISRUPTIVE
    assert strategy.stale is False


def _seed_for_basis(service: ODIService, *, evidenced: int, source_kind: str = "rest") -> str:
    job = service.add_job("Rotate a leaked secret")
    step = service.add_step(job.id, "Gather the current values", order=1, allow_empty_job_map=True)
    outcome_ids = []
    for index in range(2):
        outcome = service.add_outcome(
            job.id,
            statement=f"Minimize the time to rotate secret {index} when it leaks",
            importance=9,
            satisfaction=2,
            step_id=step.id,
        )
        outcome_ids.append(outcome.id)
    for outcome_id in outcome_ids[:evidenced]:
        service.add_evidence(
            "gong",
            source_kind,
            f"quote-{outcome_id}",
            "I rotate it by hand every time",
            outcome_id=outcome_id,
        )
    return job.id


def test_segment_basis_is_inference_without_evidence(service: ODIService) -> None:
    from agentic_odi_core.models import SegmentBasis

    job_id = _seed_for_basis(service, evidenced=0)
    (segment,) = service.segment_market(job_id=job_id, people="Platform engineers")
    assert segment.basis is SegmentBasis.JOB_STEP_INFERENCE


def test_segment_basis_is_research_evidence_when_every_outcome_is_evidenced(
    service: ODIService,
) -> None:
    from agentic_odi_core.models import SegmentBasis

    job_id = _seed_for_basis(service, evidenced=2)
    (segment,) = service.segment_market(job_id=job_id, people="Platform engineers")
    assert segment.basis is SegmentBasis.RESEARCH_EVIDENCE


def test_segment_basis_stays_inference_when_only_some_outcomes_are_evidenced(
    service: ODIService,
) -> None:
    from agentic_odi_core.models import SegmentBasis

    job_id = _seed_for_basis(service, evidenced=1)
    (segment,) = service.segment_market(job_id=job_id, people="Platform engineers")
    assert segment.basis is SegmentBasis.JOB_STEP_INFERENCE


def test_fixture_evidence_never_counts_as_research(service: ODIService) -> None:
    """A demo row is stored, but it records nothing anybody said (#78, #475)."""
    from agentic_odi_core.models import SegmentBasis

    job_id = _seed_for_basis(service, evidenced=2, source_kind="demo")
    (segment,) = service.segment_market(job_id=job_id, people="Platform engineers")
    assert segment.basis is SegmentBasis.JOB_STEP_INFERENCE


def test_inferred_segment_signal_says_candidate(service: ODIService) -> None:
    job_id = _seed_for_basis(service, evidenced=0)
    service.segment_market(job_id=job_id, people="Platform engineers")
    titles = [signal.title for signal in service.list_signals(limit=1000)]
    assert any("Candidate segment" in title for title in titles)


def _make_service(repo_kind: str, tmp_path) -> ODIService:
    from agentic_odi_core.sqlite_repository import SQLiteRepository

    if repo_kind == "memory":
        return ODIService(InMemoryRepository())
    return ODIService(SQLiteRepository(str(tmp_path / "odi.db")))


def test_manual_segment_from_add_segment_is_fresh_and_accepted_by_propose_strategy(
    seeded: tuple[ODIService, str],
) -> None:
    service, job_id = seeded
    underserved = [o.id for o in service.get_outcomes(job_id) if (o.opportunity_score or 0) > 10]

    segment = service.add_segment(
        job_id=job_id,
        name="Security leads",
        criterion="Rotating leaked secrets manually",
        outcome_ids=underserved,
    )

    assert segment.computed_at_event_id is not None
    assert segment.stale is False
    assert service.propose_strategy().kind is StrategyKind.DIFFERENTIATED
    assert service.propose_strategy(segment_ids=[segment.id]).segment_id == segment.id


def test_accepted_candidate_segment_is_fresh_and_accepted_by_propose_strategy(
    service: ODIService,
) -> None:
    job = service.add_job("Rotate a leaked secret")
    for idx in range(3):
        service.add_outcome(
            job.id,
            statement=f"Minimize the time it takes to rotate secret {idx} when a secret leaks",
            importance=9,
            satisfaction=2,
        )
    service.add_outcome(
        job.id,
        statement="Minimize the time it takes to verify the new value when deploying",
        importance=5,
        satisfaction=5,
    )
    candidates = service.suggest_segments(job.id)
    assert candidates.has_candidates

    segment = service.accept_segment_candidate(job.id, candidates.candidates[0].fingerprint)

    assert segment.computed_at_event_id is not None
    assert segment.stale is False
    assert service.propose_strategy().kind is StrategyKind.DIFFERENTIATED
    assert service.propose_strategy(segment_ids=[segment.id]).segment_id == segment.id


def test_legacy_unstamped_segment_is_still_refused_as_stale_by_propose_strategy(
    seeded: tuple[ODIService, str],
) -> None:
    service, job_id = seeded
    underserved = [o.id for o in service.get_outcomes(job_id) if (o.opportunity_score or 0) > 10]
    legacy = service.save_segment(
        _segment(job_id, underserved).model_copy(update={"verdict": SegmentVerdict.UNDERSERVED})
    )

    assert legacy.computed_at_event_id is None
    assert legacy.stale is True
    with pytest.raises(NoStrategyEvidenceError, match="stale"):
        service.propose_strategy()
    with pytest.raises(NoStrategyEvidenceError, match=legacy.id):
        service.propose_strategy(segment_ids=[legacy.id])


def test_refresh_segment_recomputes_verdict_and_preserves_custom_segment_identity(
    seeded: tuple[ODIService, str],
) -> None:
    service, job_id = seeded
    underserved = [o.id for o in service.get_outcomes(job_id) if (o.opportunity_score or 0) > 10]
    segment = service.add_segment(
        job_id=job_id,
        name="Security leads",
        criterion="Rotating leaked secrets manually",
        outcome_ids=underserved,
    )
    for outcome_id in underserved:
        service.update_outcome(outcome_id, {"satisfaction": 9})

    assert service.get_segment(segment.id).stale is True
    with pytest.raises(NoStrategyEvidenceError, match="stale"):
        service.propose_strategy(segment_ids=[segment.id])

    refreshed = service.refresh_segment(segment.id)

    assert refreshed.id == segment.id
    assert refreshed.name == segment.name
    assert refreshed.verdict is SegmentVerdict.OVERSERVED
    assert refreshed.stale is False
    strategy = service.propose_strategy(segment_ids=[segment.id])
    assert strategy.kind is StrategyKind.DISRUPTIVE

    with pytest.raises(SegmentNotFoundError):
        service.refresh_segment("missing-segment")


@pytest.mark.parametrize("repo_kind", ["memory", "sqlite"])
def test_chat_message_preserves_freshness_while_outcome_update_invalidates(
    repo_kind: str, tmp_path
) -> None:
    service = _make_service(repo_kind, tmp_path)
    job = service.add_job("Rotate a leaked secret")
    step = service.add_step(job.id, "Gather values", order=1, allow_empty_job_map=True)
    o1 = service.add_outcome(
        job.id,
        statement="Minimize the time it takes to rotate the secret when it leaks",
        importance=9,
        satisfaction=2,
        step_id=step.id,
    )
    service.add_outcome(
        job.id,
        statement="Minimize the number of missed values after rotation",
        importance=8,
        satisfaction=3,
        step_id=step.id,
    )
    verify = service.add_step(job.id, "Verify value", order=2, allow_empty_job_map=True)
    service.add_outcome(
        job.id,
        statement="Minimize the time it takes to verify the new value when deploying",
        importance=5,
        satisfaction=5,
        step_id=verify.id,
    )
    segment = service.segment_market()[0]
    before_input = service.repo.last_input_event_id()
    before_event = service.repo.last_event_id()

    conv = service.start_conversation("Strategy review")
    service.append_message(conv.id, "user", "What strategy should we pick?")
    service.append_message(conv.id, "assistant", "Let me propose one from the segment.")
    service.save_brief(product_name="SecretGuard")
    service.remember("Keep recommendations grounded in evidence")

    assert service.repo.last_event_id() > before_event
    assert service.repo.last_input_event_id() == before_input
    assert service.get_segment(segment.id).stale is False
    assert service.propose_strategy(segment_ids=[segment.id]).kind is StrategyKind.DIFFERENTIATED

    service.update_outcome(o1.id, {"satisfaction": 8})

    assert service.repo.last_input_event_id() > before_input
    assert service.get_segment(segment.id).stale is True
    with pytest.raises(NoStrategyEvidenceError, match="stale"):
        service.propose_strategy(segment_ids=[segment.id])


@pytest.mark.parametrize("repo_kind", ["memory", "sqlite"])
def test_attaching_evidence_invalidates_segment_freshness(repo_kind: str, tmp_path) -> None:
    service = _make_service(repo_kind, tmp_path)
    job = service.add_job("Rotate a leaked secret")
    step = service.add_step(job.id, "Gather values", order=1, allow_empty_job_map=True)
    o1 = service.add_outcome(
        job.id,
        statement="Minimize the time it takes to rotate the secret when it leaks",
        importance=9,
        satisfaction=2,
        step_id=step.id,
    )
    service.add_outcome(
        job.id,
        statement="Minimize the number of missed values after rotation",
        importance=8,
        satisfaction=3,
        step_id=step.id,
    )
    verify = service.add_step(job.id, "Verify value", order=2, allow_empty_job_map=True)
    service.add_outcome(
        job.id,
        statement="Minimize the time it takes to verify the new value when deploying",
        importance=5,
        satisfaction=5,
        step_id=verify.id,
    )
    segment = service.segment_market(people="Platform engineers")[0]
    before_input = service.repo.last_input_event_id()

    service.add_evidence(
        "gong",
        "rest",
        "quote-1",
        "Rotating secrets takes half a day.",
        outcome_id=o1.id,
    )

    assert service.repo.last_input_event_id() > before_input
    assert service.get_segment(segment.id).stale is True
    with pytest.raises(NoStrategyEvidenceError, match="stale"):
        service.propose_strategy(segment_ids=[segment.id])


def test_refresh_segment_downgrades_basis_when_supporting_evidence_is_removed(
    service: ODIService,
) -> None:
    from agentic_odi_core.models import SegmentBasis

    job_id = _seed_for_basis(service, evidenced=2)
    verify = service.add_step(job_id, "Verify value", order=2, allow_empty_job_map=True)
    service.add_outcome(
        job_id,
        statement="Minimize the time it takes to verify the new value when deploying",
        importance=5,
        satisfaction=5,
        step_id=verify.id,
    )
    segment = service.segment_market(job_id=job_id, people="Platform engineers")[0]
    assert segment.basis is SegmentBasis.RESEARCH_EVIDENCE

    evidence_id = service.repo.list_evidence()[0].id
    assert service.repo.delete_evidence(evidence_id) is True
    assert service.get_segment(segment.id).stale is True

    refreshed = service.refresh_segment(segment.id)

    assert refreshed.id == segment.id
    assert refreshed.stale is False
    assert refreshed.basis is SegmentBasis.JOB_STEP_INFERENCE
    strategy = service.propose_strategy(segment_ids=[segment.id])
    assert strategy.basis is SegmentBasis.JOB_STEP_INFERENCE


def test_segment_market_refreshes_stale_custom_segment_preserving_identity(
    seeded: tuple[ODIService, str],
) -> None:
    service, job_id = seeded
    underserved = [o.id for o in service.get_outcomes(job_id) if (o.opportunity_score or 0) > 10]
    custom = service.add_segment(
        job_id=job_id,
        name="Security leads",
        criterion="Rotating leaked secrets manually",
        outcome_ids=underserved,
    )
    for outcome_id in underserved:
        service.update_outcome(outcome_id, {"satisfaction": 9})

    assert service.get_segment(custom.id).stale is True
    with pytest.raises(NoStrategyEvidenceError, match="stale"):
        service.propose_strategy(segment_ids=[custom.id])

    service.segment_market(job_id=job_id)

    refreshed = service.get_segment(custom.id)
    assert refreshed.id == custom.id
    assert refreshed.name == "Security leads"
    assert refreshed.verdict is SegmentVerdict.OVERSERVED
    assert refreshed.stale is False
    assert service.propose_strategy(segment_ids=[custom.id]).kind is StrategyKind.DISRUPTIVE
