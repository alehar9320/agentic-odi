"""InMemory and SQLite repositories must not diverge (#1420).

One contract, both backends: an invalid update raises and spends no event
id; deleting a job, step, outcome, or segment cascades identically —
including links, bets, score snapshots, evidence unlinking, and revision
counters — across both live state and SQLite replay, and a corrupt
historical update replays with a logged warning instead of a silent pass.
"""

from __future__ import annotations

import logging
import traceback
from pathlib import Path

import pytest
from agentic_odi_core.errors import ValidationError as OdiValidationError
from agentic_odi_core.mapping import OutcomeProposal
from agentic_odi_core.models import (
    Bet,
    BetRecord,
    BusinessImpactCategory,
    BusinessValue,
    CandidateSolution,
    CandidateStatus,
    Conversation,
    CustomerOutcome,
    CustomerValue,
    Decision,
    DecisionRecord,
    Direction,
    EntityType,
    Evidence,
    ExtractedCandidate,
    Interview,
    InterviewQuote,
    Job,
    Link,
    MeasurementRecord,
    Observation,
    Outcome,
    OutcomeCandidate,
    RelationshipType,
    ScheduledWork,
    ScoreSnapshot,
    Segment,
    SegmentVerdict,
    Step,
    Strategy,
    StrategyKind,
    Study,
    SurveyInputSet,
    Theme,
)
from agentic_odi_core.repository import InMemoryRepository, Repository
from agentic_odi_core.sqlite_repository import SQLiteRepository


@pytest.fixture(params=["memory", "sqlite"])
def repo(request: pytest.FixtureRequest, tmp_path: Path) -> Repository:
    if request.param == "memory":
        return InMemoryRepository()
    return SQLiteRepository(str(tmp_path / "odi.db"))


def _reopen(repo: Repository) -> Repository:
    if isinstance(repo, SQLiteRepository):
        repo.reload()
    return repo


def _seed(repo: Repository) -> tuple[Job, Step, Outcome]:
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


def test_invalid_job_update_raises_without_advancing_the_revision(repo: Repository) -> None:
    job, _step, _outcome = _seed(repo)
    before = repo.last_event_id()

    with pytest.raises(OdiValidationError):
        repo.update_job(job.id, {"name": 12345})

    assert repo.last_event_id() == before
    loaded = repo.get_job(job.id)
    assert loaded is not None
    assert loaded.name == "Pass on life lessons"


def test_invalid_customer_outcome_update_raises_without_advancing_the_revision(
    repo: Repository,
) -> None:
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


def test_every_invalid_update_raises_domain_error_without_advancing_revision(
    repo: Repository, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    job = repo.add_job(Job(id="job-1", name="Onboard customers"))
    step = repo.add_step(Step(id="step-1", job_id=job.id, name="Prepare", order=3))
    outcome = repo.add_outcome(
        Outcome(
            id="outcome-1",
            job_id=job.id,
            step_id=step.id,
            statement="Minimize the time it takes to onboard",
            importance=8.0,
            satisfaction=4.0,
            opportunity_score=12.0,
        )
    )
    repo.add_customer_outcome(
        CustomerOutcome(
            id="co-1",
            job_id=job.id,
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
    )
    repo.add_evidence(
        Evidence(
            id="ev-1",
            source_name="Interview 1",
            source_kind="interview",
            name="quote",
            content="It takes forever to get set up.",
            job_id=job.id,
            outcome_id=outcome.id,
        )
    )
    repo.add_decision(
        Decision(
            id="decision-1",
            job_id=job.id,
            chosen_outcome_ids=[outcome.id],
            rationale="Ship the onboarding fix",
            decided_by="team",
            decided_at="2026-01-01T00:00:00+00:00",
        )
    )
    repo.add_bet(
        Bet(
            id="bet-model-1",
            decision_id="decision-1",
            outcome_id=outcome.id,
            hypothesis="Activation rises",
            baseline=1.0,
            target=2.0,
            measure_by="2026-04-01",
        )
    )
    repo.add_extracted_candidate(
        ExtractedCandidate(
            id="ec-1",
            quote_id="quote-1",
            statement="Minimize setup time",
            job_id=job.id,
            step_id=step.id,
            outcome_id=outcome.id,
        )
    )
    repo.add_scheduled_work(
        ScheduledWork(
            id="work-1",
            name="Weekly sweep",
            schedule_expression="0 9 * * 1",
            job_id=job.id,
        )
    )
    repo.add_segment(
        Segment(
            id="segment-1",
            job_id=job.id,
            name="Onboarding pain",
            people="Admins",
            job_statement="Onboard customers",
            outcome_ids=[outcome.id],
            verdict=SegmentVerdict.UNDERSERVED,
            rationale="One outcome on the prepare step.",
            confidence=0.7,
        )
    )
    repo.add_study(Study(id="study-1", job_id=job.id, name="Onboarding wave", wave=1))
    repo.add_theme(Theme(id="theme-1", job_id=job.id, name="Onboarding friction"))
    repo.add_strategy(
        Strategy(
            id="strategy-1",
            kind=StrategyKind.DIFFERENTIATED,
            segment_id="segment-1",
            thesis="Improve onboarding outcomes",
            bets=["bet-model-1"],
            rejected=[],
        )
    )
    repo.add_interview(
        Interview(
            id="interview-1",
            job_id=job.id,
            title="Ana — onboarding",
            participant_label="Ana",
        )
    )
    repo.add_quote(
        InterviewQuote(
            id="quote-1",
            interview_id="interview-1",
            text="It takes forever to get set up.",
            ordinal=0,
        )
    )
    repo.add_candidate(
        CandidateSolution(
            id="cand-1",
            title="Guided setup",
            hypothesis="A checklist reduces time to first value.",
            outcome_ids=[outcome.id],
            strategy_path=StrategyKind.DIFFERENTIATED,
            evidence_ids=["ev-1"],
        )
    )
    repo.add_proposal(
        OutcomeProposal(
            id="proposal-1",
            evidence_id="ev-1",
            job_id=job.id,
            step_id=step.id,
            statement="Minimize the time it takes to onboard",
            direction=Direction.MINIMIZE,
            confidence=0.8,
            rationale="Repeated across interviews",
            source_name="Interview 1",
        )
    )
    repo.add_outcome_candidate(
        OutcomeCandidate(
            id="candidate-1",
            interview_id="interview-1",
            quote_id="quote-1",
            statement="Minimize the time it takes to get set up when onboarding",
            confidence=0.7,
        )
    )
    repo.add_conversation(Conversation(id="conv-1", title="Discovery chat"))
    repo.add_observation(Observation(id="obs-1", text="Prefers concise briefs"))

    cases = [
        (
            "update_job",
            lambda: repo.update_job("job-1", {"name": ""}),
            lambda: repo.get_job("job-1"),
            "name",
        ),
        (
            "update_step",
            lambda: repo.update_step("step-1", {"stage_index": 999}),
            lambda: repo.get_step("step-1"),
            "stage_index",
        ),
        (
            "update_outcome",
            lambda: repo.update_outcome("outcome-1", {"importance": 99.0}),
            lambda: repo.get_outcome("outcome-1"),
            "importance",
        ),
        (
            "update_customer_outcome",
            lambda: repo.update_customer_outcome("co-1", {"customer_value": {"importance": 99.0}}),
            lambda: repo.get_customer_outcome("co-1"),
            "customer_value",
        ),
        (
            "update_evidence",
            lambda: repo.update_evidence("ev-1", {"confidence": "not-a-confidence"}),
            lambda: repo.get_evidence("ev-1"),
            "confidence",
        ),
        (
            "update_decision",
            lambda: repo.update_decision("decision-1", {"chosen_outcome_ids": []}),
            lambda: repo.get_decision("decision-1"),
            "chosen_outcome_ids",
        ),
        (
            "update_bet",
            lambda: repo.update_bet("bet-model-1", {"hypothesis": ""}),
            lambda: repo.get_bet("bet-model-1"),
            "hypothesis",
        ),
        (
            "update_extracted_candidate",
            lambda: repo.update_extracted_candidate("ec-1", {"confidence": 999.0}),
            lambda: repo.get_extracted_candidate("ec-1"),
            "confidence",
        ),
        (
            "update_extracted_candidate_if_status",
            lambda: repo.update_extracted_candidate_if_status(
                "ec-1", CandidateStatus.PROPOSED, {"confidence": 999.0}
            ),
            lambda: repo.get_extracted_candidate("ec-1"),
            "confidence",
        ),
        (
            "update_scheduled_work",
            lambda: repo.update_scheduled_work("work-1", {"status": "not-a-status"}),
            lambda: repo.get_scheduled_work("work-1"),
            "status",
        ),
        (
            "update_segment",
            lambda: repo.update_segment("segment-1", {"confidence": 999.0}),
            lambda: repo.get_segment("segment-1"),
            "confidence",
        ),
        (
            "update_study",
            lambda: repo.update_study("study-1", {"wave": 0}),
            lambda: repo.get_study("study-1"),
            "wave",
        ),
        (
            "update_theme",
            lambda: repo.update_theme("theme-1", {"name": ""}),
            lambda: repo.get_theme("theme-1"),
            "name",
        ),
        (
            "update_strategy",
            lambda: repo.update_strategy("strategy-1", {"kind": "not-a-kind"}),
            lambda: repo.get_strategy("strategy-1"),
            "kind",
        ),
        (
            "update_interview",
            lambda: repo.update_interview("interview-1", {"title": ["SENTINEL-TITLE"]}),
            lambda: repo.get_interview("interview-1"),
            "title",
        ),
        (
            "update_candidate",
            lambda: repo.update_candidate("cand-1", {"status": "not-a-status"}),
            lambda: repo.get_candidate("cand-1"),
            "status",
        ),
        (
            "update_proposal",
            lambda: repo.update_proposal("proposal-1", {"confidence": 999.0}),
            lambda: repo.get_proposal("proposal-1"),
            "confidence",
        ),
        (
            "update_outcome_candidate",
            lambda: repo.update_outcome_candidate("candidate-1", {"confidence": 999.0}),
            lambda: repo.get_outcome_candidate("candidate-1"),
            "confidence",
        ),
        (
            "update_conversation",
            lambda: repo.update_conversation("conv-1", {"title": ["SENTINEL-TITLE"]}),
            lambda: repo.get_conversation("conv-1"),
            "title",
        ),
        (
            "update_observation",
            lambda: repo.update_observation("obs-1", {"text": ["SENTINEL-TEXT"]}),
            lambda: repo.get_observation("obs-1"),
            "text",
        ),
    ]

    for label, call, read, field_name in cases:
        before_record = read()
        assert before_record is not None, label
        before_event = repo.last_event_id()
        before_input_event = repo.last_input_event_id()

        with pytest.raises(OdiValidationError) as exc_info:
            call()

        message = str(exc_info.value)
        assert field_name in message, (label, message)
        assert "SENTINEL" not in message, (label, message)
        assert exc_info.value.__cause__ is None, label
        assert exc_info.value.__suppress_context__ is True, label
        assert "SENTINEL" not in caplog.text, (label, caplog.text)
        assert repo.last_event_id() == before_event, label
        assert repo.last_input_event_id() == before_input_event, label
        assert read() == before_record, label


def test_invalid_update_redacts_input_from_error_traceback_and_log(
    repo: Repository, caplog: pytest.LogCaptureFixture
) -> None:
    job, _step, _outcome = _seed(repo)
    secret = "!!SENT" + "INEL-SECRET!!"

    with caplog.at_level(logging.DEBUG), pytest.raises(OdiValidationError) as exc_info:
        repo.update_job(job.id, {"name": [secret]})

    exc = exc_info.value
    assert "SENTINEL" not in str(exc)
    assert exc.__cause__ is None
    assert exc.__suppress_context__ is True
    rendered = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__))
    assert secret not in rendered
    assert "SENTINEL" not in caplog.text


@pytest.mark.parametrize(
    ("updates", "fields", "rejected"),
    [
        (
            {"value_basis": "market"},
            ("value_basis", "value_source"),
            "'market'",
        ),
        (
            {"importance_n": 12345},
            ("importance_n", "score_method"),
            "12345",
        ),
        (
            {"opportunity_low": 123.45},
            ("opportunity_low", "opportunity_high"),
            "123.45",
        ),
    ],
)
def test_model_level_outcome_update_errors_name_fields_without_echoing_values(
    repo: Repository,
    updates: dict[str, object],
    fields: tuple[str, str],
    rejected: str,
) -> None:
    _job, _step, outcome = _seed(repo)
    before = repo.last_event_id()

    with pytest.raises(OdiValidationError) as exc_info:
        repo.update_outcome(outcome.id, updates)

    message = str(exc_info.value)
    assert message.startswith("invalid Outcome update: model: "), message
    for field in fields:
        assert field in message, (field, message)
    assert ": : value_error" not in message, message
    assert rejected not in message, message
    assert repo.last_event_id() == before
    assert repo.get_outcome(outcome.id) == outcome


def test_delete_job_cascades_identically(repo: Repository) -> None:
    job, step, outcome = _seed(repo)
    repo.add_decision_record(
        DecisionRecord(
            id="dec-1",
            subject_id=outcome.id,
            choice="ship",
            rationale="evidence",
            decided_at="2026-01-01T00:00:00+00:00",
        )
    )
    repo.add_bet_record(
        BetRecord(
            id="bet-rec-1",
            decision_id="dec-1",
            statement="Completion rises",
            metric="completion_rate",
        )
    )
    repo.add_measurement(
        MeasurementRecord(
            id="meas-1",
            bet_id="bet-rec-1",
            metric="completion_rate",
            observed_at="2026-01-02T00:00:00+00:00",
        )
    )

    assert repo.delete_job(job.id) is True

    for view in (repo, _reopen(repo)):
        assert view.get_job(job.id) is None
        assert view.get_step(step.id) is None
        assert view.get_outcome(outcome.id) is None
        assert view.score_snapshots == []
        assert view.extracted_candidates == {}
        assert view.decisions == {}
        assert view.bets == {}
        assert view.decision_records == {}
        assert view.bet_records == {}
        assert view.measurements == {}
        assert view.survey_input_sets == {}
        assert view.links == {}


def test_delete_step_cascades_identically(repo: Repository) -> None:
    job, step, outcome = _seed(repo)
    repo.add_link(
        Link(
            source_type=EntityType.STEP,
            source_id=step.id,
            target_type=EntityType.OUTCOME,
            target_id=outcome.id,
            relationship_type=RelationshipType.RELATES_TO,
        )
    )

    assert repo.delete_step(step.id) is True

    for view in (repo, _reopen(repo)):
        assert view.get_job(job.id) is not None
        assert view.get_step(step.id) is None
        assert view.get_outcome(outcome.id) is None
        assert view.score_snapshots == []
        assert view.extracted_candidates == {}
        # The PR decision itself is history: it survives, referencing the deleted
        # outcome, so review can report it orphaned — but its bets cascade.
        assert len(view.decisions) == 1
        assert view.bets == {}
        assert view.survey_input_sets == {}
        assert view.links == {}


def test_delete_step_nulls_evidence_outcome_id_for_removed_outcomes(repo: Repository) -> None:
    job, step, outcome = _seed(repo)
    other_step = repo.add_step(Step(job_id=job.id, name="Locate", order=2))
    other_outcome = repo.add_outcome(
        Outcome(job_id=job.id, step_id=other_step.id, statement="Minimize lookup time")
    )
    ev_both = repo.add_evidence(
        Evidence(
            source_name="Interview",
            source_kind="interview",
            name="both",
            content="Planning takes too long",
            job_id=job.id,
            step_id=step.id,
            outcome_id=outcome.id,
        )
    )
    # Evidence linked to the removed outcome without matching step_id (e.g.
    # outcome-level evidence whose step_id was omitted or later moved).
    ev_outcome_only = repo.add_evidence(
        Evidence(
            source_name="Interview",
            source_kind="interview",
            name="outcome-only",
            content="Lesson templates are hard to find",
            job_id=job.id,
            step_id=None,
            outcome_id=outcome.id,
        )
    )
    ev_other = repo.add_evidence(
        Evidence(
            source_name="Interview",
            source_kind="interview",
            name="other",
            content="Lookup is slow",
            job_id=job.id,
            step_id=other_step.id,
            outcome_id=other_outcome.id,
        )
    )

    assert repo.delete_step(step.id) is True

    for view in (repo, _reopen(repo)):
        assert view.list_evidence(outcome_id=outcome.id) == []
        loaded_both = view.get_evidence(ev_both.id)
        loaded_outcome_only = view.get_evidence(ev_outcome_only.id)
        loaded_other = view.get_evidence(ev_other.id)
        assert loaded_both is not None
        assert loaded_both.step_id is None
        assert loaded_both.outcome_id is None
        assert loaded_both.job_id == job.id
        assert loaded_outcome_only is not None
        assert loaded_outcome_only.outcome_id is None
        assert loaded_other is not None
        assert loaded_other.step_id == other_step.id
        assert loaded_other.outcome_id == other_outcome.id


def test_delete_outcome_drops_its_links_and_referencing_bets(repo: Repository) -> None:
    job, _step, outcome = _seed(repo)
    other_outcome = repo.add_outcome(
        Outcome(job_id=job.id, statement="Minimize the time to grade a lesson")
    )
    decision = next(iter(repo.decisions.values()))
    kept_bet = repo.add_bet(
        Bet(
            decision_id=decision.id,
            outcome_id=other_outcome.id,
            hypothesis="Rubrics cut grading time",
            baseline=1.0,
            target=2.0,
            measure_by="2026-07-01",
        )
    )

    assert repo.delete_outcome(outcome.id) is True

    for view in (repo, _reopen(repo)):
        assert view.links == {}
        assert view.score_snapshots == []
        assert len(view.decisions) == 1
        assert [b.id for b in view.list_bets(job_id=job.id)] == [kept_bet.id]


def test_delete_job_matches_links_by_entity_type_and_id(repo: Repository) -> None:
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

    for view in (repo, _reopen(repo)):
        assert view.get_link(removed.id) is None
        assert view.get_link(surviving.id) is not None


def test_invalid_segment_and_strategy_updates_raise_without_advancing_revision(
    repo: Repository,
) -> None:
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
    loaded_segment = repo.get_segment(segment.id)
    assert loaded_segment is not None and loaded_segment.confidence == 0.8

    with pytest.raises(OdiValidationError):
        repo.update_strategy(strategy.id, {"kind": "not-a-kind"})
    assert repo.last_event_id() == before
    loaded_strategy = repo.get_strategy(strategy.id)
    assert loaded_strategy is not None and loaded_strategy.kind == StrategyKind.DIFFERENTIATED

    updated_segment = repo.update_segment(segment.id, {"confidence": 0.9})
    assert updated_segment is not None and updated_segment.confidence == 0.9
    assert updated_segment.id == segment.id
    assert repo.last_event_id() == before + 1

    updated_strategy = repo.update_strategy(strategy.id, {"kind": StrategyKind.DISRUPTIVE})
    assert updated_strategy is not None and updated_strategy.kind == StrategyKind.DISRUPTIVE
    assert updated_strategy.id == strategy.id
    assert repo.last_event_id() == before + 2


def test_update_segment_with_default_id_preserves_entity_id(repo: Repository) -> None:
    # Segment created without an explicit id relies on the model default_factory;
    # update_segment must keep the stored key rather than minting a new uuid.
    segment = repo.add_segment(
        Segment(
            name="Ops",
            people="Platform engineers",
            job_statement="Rotate secrets",
            rationale="High volume",
            confidence=0.8,
        )
    )

    updated = repo.update_segment(segment.id, {"confidence": 0.85})
    assert updated is not None
    assert updated.id == segment.id

    for view in (repo, _reopen(repo)):
        loaded = view.get_segment(segment.id)
        assert loaded is not None
        assert loaded.id == segment.id
        assert loaded.confidence == 0.85


def test_update_outcome_candidate_preserves_generated_id(repo: Repository) -> None:
    candidate = OutcomeCandidate(
        interview_id="interview-1",
        quote_id="quote-1",
        statement="Minimize the time it takes to get set up when onboarding",
        confidence=0.7,
    )
    repo.add_outcome_candidate(candidate)

    updated = repo.update_outcome_candidate(candidate.id, {"statement": "updated"})
    assert updated is not None and updated.id == candidate.id

    for view in (repo, _reopen(repo)):
        loaded = view.get_outcome_candidate(candidate.id)
        assert loaded is not None
        assert loaded.id == candidate.id
        assert loaded.statement == "updated"


def test_delete_segment_advances_revisions_and_drops_links(repo: Repository) -> None:
    job = repo.add_job(Job(name="Rotate secrets"))
    segment = repo.add_segment(
        Segment(
            job_id=job.id,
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
    repo.add_link(
        Link(
            source_type=EntityType.SEGMENT,
            source_id=segment.id,
            target_type=EntityType.JOB,
            target_id=job.id,
            relationship_type=RelationshipType.RELATES_TO,
        )
    )
    repo.add_link(
        Link(
            source_type=EntityType.STRATEGY,
            source_id=strategy.id,
            target_type=EntityType.SEGMENT,
            target_id=segment.id,
            relationship_type=RelationshipType.RELATES_TO,
        )
    )
    before_event = repo.last_event_id()
    before_input_event = repo.last_input_event_id()

    assert repo.delete_segment(segment.id) is True

    for view in (repo, _reopen(repo)):
        assert view.last_event_id() == before_event + 1
        assert view.last_input_event_id() == before_input_event + 1
        assert view.get_segment(segment.id) is None
        assert view.get_strategy(strategy.id) is None
        assert view.links == {}


def test_corrupt_sqlite_update_event_replays_with_a_warning(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))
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


def test_chat_and_operational_writes_advance_event_id_without_advancing_input_revision(
    repo: Repository,
) -> None:
    from agentic_odi_core.models import Brief, Message, StudyUsage

    job, _step, outcome = _seed(repo)
    study = repo.add_study(Study(id="study-parity", job_id=job.id, name="Wave 1", wave=1))
    before_event = repo.last_event_id()
    before_input = repo.last_input_event_id()

    conv = repo.add_conversation(Conversation(id="conv-parity", title="Chat"))
    repo.add_message(Message(id="msg-parity", conversation_id=conv.id, role="user", content="hi"))
    repo.update_conversation(conv.id, {"head_id": "msg-parity"})
    repo.save_brief(Brief(product_name="Agentic ODI"))
    obs = repo.add_observation(Observation(id="obs-parity", text="Prefers concise briefs"))
    repo.update_observation(obs.id, {"status": "confirmed"})
    repo.delete_observation(obs.id)
    work = repo.add_scheduled_work(
        ScheduledWork(id="work-parity", name="Sweep", schedule_expression="0 9 * * 1")
    )
    repo.delete_scheduled_work(work.id)
    repo.add_study_usage(
        StudyUsage(
            id="usage-parity",
            study_id=study.id,
            model="gpt-5",
            input_tokens=100,
            output_tokens=50,
            duration_ms=250,
        )
    )
    cand = repo.add_candidate(
        CandidateSolution(
            id="cand-parity",
            title="Vault helper",
            hypothesis="Automate secret rotation",
            outcome_ids=[outcome.id],
            strategy_path=StrategyKind.DIFFERENTIATED,
        )
    )
    repo.update_candidate(cand.id, {"status": CandidateStatus.ACCEPTED})
    repo.delete_conversation(conv.id)

    expected_event = before_event + 13
    assert repo.last_event_id() == expected_event
    assert repo.last_input_event_id() == before_input

    reopened = _reopen(repo)
    assert reopened.last_event_id() == expected_event
    assert reopened.last_input_event_id() == before_input

    reopened.add_evidence(
        Evidence(
            id="ev-parity",
            source_name="Interview",
            source_kind="interview",
            name="quote",
            content="Needs faster rotation.",
            job_id=job.id,
            outcome_id=outcome.id,
        )
    )
    assert reopened.last_event_id() == expected_event + 1
    assert reopened.last_input_event_id() == expected_event + 1
    assert reopened.last_input_event_id() > before_input

    reloaded = _reopen(reopened)
    assert reloaded.last_event_id() == expected_event + 1
    assert reloaded.last_input_event_id() == expected_event + 1
    assert reloaded.last_input_event_id() > before_input


def test_delete_job_cascades_segments_and_strategies(repo: Repository) -> None:
    job = repo.add_job(Job(name="Ship releases", description=""))
    other = repo.add_job(Job(name="Other job", description=""))
    seg = repo.add_segment(
        Segment(
            job_id=job.id,
            name="Release owners",
            people="Platform engineers",
            job_statement="Ship releases",
            rationale="High urgency",
            confidence=0.8,
        )
    )
    other_seg = repo.add_segment(
        Segment(
            job_id=other.id,
            name="Other owners",
            people="Other team",
            job_statement="Other job",
            rationale="Keep intact",
            confidence=0.7,
        )
    )
    strat = repo.add_strategy(
        Strategy(
            kind=StrategyKind.DIFFERENTIATED,
            segment_id=seg.id,
            thesis="Underserved segment",
        )
    )
    other_strat = repo.add_strategy(
        Strategy(
            kind=StrategyKind.DIFFERENTIATED,
            segment_id=other_seg.id,
            thesis="Keep other job intact",
        )
    )
    repo.add_link(
        Link(
            source_type=EntityType.SEGMENT,
            source_id=seg.id,
            target_type=EntityType.JOB,
            target_id=other.id,
            relationship_type=RelationshipType.RELATES_TO,
        )
    )
    repo.add_link(
        Link(
            source_type=EntityType.STRATEGY,
            source_id=strat.id,
            target_type=EntityType.JOB,
            target_id=other.id,
            relationship_type=RelationshipType.RELATES_TO,
        )
    )

    assert repo.delete_job(job.id) is True
    for view in (repo,):
        assert view.get_segment(seg.id) is None
        assert view.get_strategy(strat.id) is None
        assert view.get_segment(other_seg.id) is not None
        assert view.get_strategy(other_strat.id) is not None
        assert view.links == {}

    reopened = _reopen(repo)
    assert reopened.get_segment(seg.id) is None
    assert reopened.get_strategy(strat.id) is None
    assert reopened.get_segment(other_seg.id) is not None
    assert reopened.get_strategy(other_strat.id) is not None
    assert reopened.links == {}
