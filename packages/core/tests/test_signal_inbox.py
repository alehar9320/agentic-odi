"""Signals: fingerprint dedupe, emissions from real mutations, the attention budget.

A signal must describe something that actually happened, so these tests assert
on the pairing between a write and the one signal it produces — and on the
writes that deliberately produce nothing.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

import pytest
from agentic_odi_core import (
    InMemoryRepository,
    JobStage,
    ODIService,
    Segment,
    Signal,
    SignalBudget,
    SignalKind,
    SignalNotFoundError,
)
from agentic_odi_core.errors import ConfigurationError
from agentic_odi_core.repository import Repository
from agentic_odi_core.services import _opportunity_crossing
from agentic_odi_core.sqlite_repository import SQLiteRepository

STATEMENT = "Minimize the time it takes to deploy a release during an incident"
STAGES = list(JobStage)


def _service(budget: SignalBudget | None = None) -> ODIService:
    return ODIService(InMemoryRepository(), budget=budget)


def _job(service: ODIService) -> str:
    return service.add_job(name="Ship a service", description="Release platform").id


def _kinds(service: ODIService) -> list[str]:
    return [signal.kind.value for signal in service.list_signals(limit=1000)]


def _clear(service: ODIService) -> None:
    for signal in service.list_signals(limit=1000):
        service.dismiss_signal(signal.id)


def test_fingerprint_is_a_sha256_over_the_fact_and_dedupes() -> None:
    service = _service()
    first = service.record_signal(
        SignalKind.EVIDENCE_INGESTED,
        "Evidence arrives",
        subject_kind="evidence",
        subject_id="e-1",
        discriminator="e-1",
    )
    again = service.record_signal(
        SignalKind.EVIDENCE_INGESTED,
        "Evidence arrives",
        subject_kind="evidence",
        subject_id="e-1",
        discriminator="e-1",
    )

    assert again.id == first.id
    assert len(service.list_signals()) == 1
    expected = hashlib.sha256(b"evidence_ingested|evidence|e-1|e-1").hexdigest()
    assert first.fingerprint == expected

    other = service.record_signal(
        SignalKind.EVIDENCE_INGESTED, "Other evidence", subject_kind="evidence", subject_id="e-2"
    )
    assert other.id != first.id
    assert len(service.list_signals()) == 2


def test_adding_a_job_emits_one_job_added_signal() -> None:
    service = _service()
    job_id = _job(service)

    feed = service.list_signals()
    assert [signal.kind for signal in feed] == [SignalKind.JOB_ADDED]
    assert feed[0].subject_kind == "job"
    assert feed[0].subject_id == job_id
    assert feed[0].severity == "info"
    assert "Ship a service" in feed[0].title


def test_creating_an_outcome_is_quiet_and_re_scoring_it_is_not() -> None:
    service = _service()
    job_id = _job(service)
    outcome = service.add_outcome(job_id, STATEMENT, importance=6.0, satisfaction=5.0)
    _clear(service)

    service.update_outcome(outcome.id, {"statement": STATEMENT})
    assert _kinds(service) == []

    service.update_outcome(outcome.id, {"importance": 7.0, "satisfaction": 5.0})
    assert _kinds(service) == ["outcome_scored"]
    scored = service.list_signals()[0]
    assert "7.0" in (scored.detail or "")


def test_crossing_ten_upward_is_urgent_and_downward_is_a_notice() -> None:
    service = _service()
    job_id = _job(service)
    outcome = service.add_outcome(job_id, STATEMENT, importance=6.0, satisfaction=5.0)
    _clear(service)

    service.update_outcome(outcome.id, {"importance": 9.0, "satisfaction": 2.0})
    up = next(s for s in service.list_signals() if s.kind is SignalKind.OPPORTUNITY_CROSSED)
    assert up.severity == "urgent"
    assert "(up)" in up.title
    assert "7.0 -> 16.0" in up.title
    assert "crossed 10" not in up.title
    assert up.detail == "7.0 -> 16.0"

    _clear(service)
    service.update_outcome(outcome.id, {"importance": 6.0, "satisfaction": 6.0})
    down = next(s for s in service.list_signals() if s.kind is SignalKind.OPPORTUNITY_CROSSED)
    assert down.severity == "notice"
    assert "(down)" in down.title

    _clear(service)
    service.update_outcome(outcome.id, {"importance": 5.0, "satisfaction": 5.0})
    assert "opportunity_crossed" not in _kinds(service)


def test_a_score_change_repeats_only_when_the_scores_really_change() -> None:
    service = _service()
    job_id = _job(service)
    outcome = service.add_outcome(job_id, STATEMENT, importance=6.0, satisfaction=5.0)
    _clear(service)

    service.update_outcome(outcome.id, {"importance": 8.0, "satisfaction": 4.0})
    service.update_outcome(outcome.id, {"importance": 8.0, "satisfaction": 4.0})
    assert _kinds(service).count("outcome_scored") == 1


def _rescored(service: ODIService, source_event_id: int | None = None) -> Signal:
    return service.record_signal(
        SignalKind.OUTCOME_SCORED,
        'Outcome re-scored: "Min x"',
        subject_kind="outcome",
        subject_id="o1",
        discriminator="importance=8.0,satisfaction=4.0",
        source_event_id=source_event_id,
    )


def test_the_same_value_from_two_changes_is_two_signals() -> None:
    """A score the feed has seen before can still be news: it moved again."""
    service = _service()

    first = _rescored(service, source_event_id=4)
    second = _rescored(service, source_event_id=7)

    assert second.id != first.id
    assert len(service.list_signals()) == 2


def test_replaying_one_change_stores_one_signal() -> None:
    """The source id is the change, not the call that reported it."""
    service = _service()

    first = _rescored(service, source_event_id=7)
    again = _rescored(service, source_event_id=7)

    assert again.id == first.id
    assert len(service.list_signals()) == 1


def test_a_signal_without_a_source_event_keeps_the_fingerprint_it_had() -> None:
    service = _service()

    signal = _rescored(service)

    expected = hashlib.sha256(
        b"outcome_scored|outcome|o1|importance=8.0,satisfaction=4.0"
    ).hexdigest()
    assert signal.fingerprint == expected


def test_a_score_that_moves_away_and_back_signals_every_move() -> None:
    service = _service()
    job_id = _job(service)
    outcome = service.add_outcome(job_id, STATEMENT, importance=5.0, satisfaction=5.0)
    _clear(service)

    for score in (8.0, 5.0, 8.0, 5.0):
        service.update_outcome(outcome.id, {"importance": score, "satisfaction": score})

    assert _kinds(service).count("outcome_scored") == 4

    service.update_outcome(outcome.id, {"importance": 5.0, "satisfaction": 5.0})
    assert _kinds(service).count("outcome_scored") == 4


def test_evidence_ingest_and_promotion_each_emit_their_own_signal() -> None:
    service = _service()
    job_id = _job(service)
    evidence = service.add_evidence(
        source_name="gong",
        source_kind="mcp",
        name="customer call",
        content="Deploying during an incident takes hours",
        job_id=job_id,
    )
    _clear(service)

    assert _kinds(service) == []
    service.add_evidence(
        source_name="gong",
        source_kind="mcp",
        name="second call",
        content="Nothing to do with deploys",
        job_id=job_id,
    )
    assert _kinds(service) == ["evidence_ingested"]

    _clear(service)
    outcome = service.promote_evidence(
        evidence.id, "outcome", job_id=job_id, statement=STATEMENT, importance=8.0, satisfaction=3.0
    )
    assert _kinds(service) == ["evidence_promoted"]
    signal = service.list_signals()[0]
    assert signal.subject_kind == "outcome"
    assert signal.subject_id == outcome.id
    assert signal.severity == "notice"


def test_job_map_complete_fires_once_when_all_stages_are_covered() -> None:
    service = _service()
    job_id = _job(service)
    _clear(service)

    for index, stage in enumerate(STAGES[:-1], start=1):
        service.add_step(
            job_id=job_id, name=f"Step {index}", order=index, stage=stage, allow_empty_job_map=True
        )
    assert "job_map_completed" not in _kinds(service)

    final = STAGES[-1]
    service.add_step(
        job_id=job_id,
        name=f"Step {len(STAGES)}",
        order=len(STAGES),
        stage=final,
        allow_empty_job_map=True,
    )
    assert _kinds(service).count("job_map_completed") == 1

    service.add_step(
        job_id=job_id, name="Extra", order=1, stage=JobStage.DEFINE, allow_empty_job_map=True
    )
    assert _kinds(service).count("job_map_completed") == 1


def test_a_stage_edit_can_complete_the_map() -> None:
    service = _service()
    job_id = _job(service)
    for index, stage in enumerate(STAGES[:-1], start=1):
        service.add_step(
            job_id=job_id, name=f"Step {index}", order=index, stage=stage, allow_empty_job_map=True
        )
    loose = service.add_step(
        job_id=job_id, name="Unclassified", order=len(STAGES), allow_empty_job_map=True
    )
    _clear(service)

    service.update_step(loose.id, {"name": "Renamed only"})
    assert "job_map_completed" not in _kinds(service)

    service.update_step(loose.id, {"stage": STAGES[-1]})
    assert _kinds(service) == ["job_map_completed"]


def test_deletions_emit_nothing_but_signals_outlive_their_subject() -> None:
    service = _service()
    job_id = _job(service)
    evidence = service.add_evidence(
        source_name="gong",
        source_kind="mcp",
        name="call",
        content="Deploy pain",
        job_id=job_id,
    )
    assert len(service.list_signals(limit=1000)) == 2

    service.delete_evidence(evidence.id)
    service.delete_job(job_id)

    assert service.repo.get_job(job_id) is None
    assert service.repo.get_evidence(evidence.id) is None
    assert _kinds(service) == ["evidence_ingested", "job_added"]


def test_the_budget_caps_surfaced_signals_and_marks_the_rest_suppressed() -> None:
    service = _service(SignalBudget(daily_cap=2))
    for index in range(5):
        service.record_signal(
            SignalKind.JOB_ADDED,
            f"Job {index}",
            subject_kind="job",
            subject_id=f"j-{index}",
            discriminator=f"j-{index}",
        )

    feed = service.list_signals(limit=1000)
    assert [signal.title for signal in feed] == ["Job 1", "Job 0"]
    assert len(service.repo.signals) == 5
    assert service.count_unread_signals() == 2


def test_urgent_signals_bypass_a_spent_budget() -> None:
    service = _service(SignalBudget(daily_cap=0))
    service.record_signal(SignalKind.JOB_ADDED, "Quiet", subject_kind="job", subject_id="j-1")
    loud = service.record_signal(
        SignalKind.OPPORTUNITY_CROSSED,
        "Crossed",
        subject_kind="outcome",
        subject_id="o-1",
        severity="urgent",
    )

    assert loud.suppressed is False
    assert [signal.suppressed for signal in service.list_signals(limit=1000)] == [False]


def test_a_signal_never_exceeds_the_title_contract() -> None:
    service = _service()
    signal = service.record_signal(SignalKind.JOB_ADDED, "x" * 500, subject_id="j-1")
    assert len(signal.title) == 120


def test_the_budget_reads_the_environment_when_not_given_one(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_SIGNAL_BUDGET", "1")
    service = _service()
    service.record_signal(SignalKind.JOB_ADDED, "One", subject_id="j-1")
    second = service.record_signal(SignalKind.JOB_ADDED, "Two", subject_id="j-2")
    assert second.suppressed is True

    monkeypatch.setenv("AGENTIC_ODI_SIGNAL_BUDGET", "not-a-number")
    with pytest.raises(ConfigurationError) as exc_info:
        SignalBudget.from_env()

    assert "AGENTIC_ODI_SIGNAL_BUDGET" in str(exc_info.value)

    with pytest.raises(ConfigurationError):
        _service()


def test_malformed_budget_mid_process_rolls_back_evidence_write(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#1084: a mid-process bad budget must not commit evidence without its signal."""
    db_path = tmp_path / "odi.db"
    service = ODIService(SQLiteRepository(db_path))

    monkeypatch.setenv("AGENTIC_ODI_SIGNAL_BUDGET", "20/day")
    with pytest.raises(ConfigurationError):
        service.add_evidence(
            source_kind="interview",
            source_name="call-1",
            name="Quote",
            content="Config drift bites every deploy.",
        )

    assert service.list_evidence() == []
    assert service.list_signals() == []

    monkeypatch.setenv("AGENTIC_ODI_SIGNAL_BUDGET", "5")
    saved = service.add_evidence(
        source_kind="interview",
        source_name="call-1",
        name="Quote",
        content="Config drift bites every deploy.",
    )
    assert len(service.list_evidence()) == 1
    assert any(s.subject_id == saved.id for s in service.list_signals())


def test_read_and_dismiss_move_the_badge_and_the_feed() -> None:
    service = _service()
    _job(service)
    signal = service.list_signals()[0]

    assert service.count_unread_signals() == 1
    assert [s.id for s in service.list_signals(unread_only=True)] == [signal.id]

    read = service.mark_signal_read(signal.id)
    assert read.read_at is not None
    assert service.count_unread_signals() == 0
    assert service.list_signals(unread_only=True) == []

    dismissed = service.dismiss_signal(signal.id)
    assert dismissed.dismissed_at is not None
    assert service.list_signals() == []


def test_unknown_signal_raises_a_typed_not_found() -> None:
    service = _service()
    for action in (service.mark_signal_read, service.dismiss_signal):
        with pytest.raises(SignalNotFoundError):
            action("nope")


def test_a_subject_read_filters_before_the_page_and_by_kind() -> None:
    """A subject's history is not a page of the whole feed it falls outside."""
    service = _service()
    for index in range(3):
        service.record_signal(
            SignalKind.OUTCOME_SCORED,
            f"Outcome {index}",
            subject_kind="outcome",
            subject_id=f"o-{index}",
            discriminator=f"o-{index}",
        )
    service.record_signal(
        SignalKind.JOB_ADDED,
        "Job",
        subject_kind="job",
        subject_id="o-0",
        discriminator="job",
    )

    about_outcomes = service.list_signals(subject_kind="outcome", subject_ids=["o-0", "o-1"])
    # Ids are unique within a kind, so the job signal on the same id is out.
    assert [signal.title for signal in about_outcomes] == ["Outcome 1", "Outcome 0"]

    # The filter applies before the page: the outcome is older than the feed's
    # newest signal, and it still gets its own read.
    assert [
        signal.title
        for signal in service.list_signals(limit=1, subject_kind="outcome", subject_ids=["o-0"])
    ] == ["Outcome 0"]
    # Ids alone narrow by id, so a caller that names no kind reads every kind
    # that carries one of them.
    assert [signal.title for signal in service.list_signals(limit=1, subject_ids=["o-0"])] == [
        "Job"
    ]

    # No subjects is a filter that matches nothing, never the whole feed.
    assert service.list_signals(subject_ids=[]) == []


@pytest.mark.parametrize("backend", ["memory", "sqlite"])
def test_subject_kind_filter_without_subject_ids_matches_across_repositories(
    backend: str, tmp_path: Path
) -> None:
    """Passing subject_kind without subject_ids narrows by kind on both stores."""
    repo: Repository = (
        InMemoryRepository() if backend == "memory" else SQLiteRepository(str(tmp_path / "odi.db"))
    )
    service = ODIService(repo)
    service.record_signal(
        SignalKind.JOB_ADDED,
        "Job signal",
        subject_kind="job",
        subject_id="j-1",
        discriminator="j-1",
    )
    service.record_signal(
        SignalKind.OUTCOME_SCORED,
        "Outcome signal",
        subject_kind="outcome",
        subject_id="o-1",
        discriminator="o-1",
    )
    service.record_signal(
        SignalKind.EVIDENCE_INGESTED,
        "Evidence signal",
        subject_kind="evidence",
        subject_id="e-1",
        discriminator="e-1",
    )

    assert [s.title for s in service.list_signals(subject_kind="outcome")] == ["Outcome signal"]
    assert [s.title for s in service.list_signals(subject_kind="evidence")] == ["Evidence signal"]
    assert len(service.list_signals()) == 3
    assert service.list_signals(subject_kind="outcome", subject_ids=[]) == []


def test_the_feed_is_newest_first_and_honours_the_limit() -> None:
    service = _service()
    for index in range(4):
        service.record_signal(SignalKind.JOB_ADDED, f"Job {index}", subject_id=f"j-{index}")

    feed = service.list_signals(limit=1000)
    assert [signal.title for signal in feed] == ["Job 3", "Job 2", "Job 1", "Job 0"]
    assert [signal.title for signal in service.list_signals(limit=2)] == ["Job 3", "Job 2"]


@pytest.mark.parametrize(
    ("before", "after", "expected"),
    [
        (9.0, 10.0, None),
        (10.0, 11.0, ("up", "urgent")),
        (11.0, 10.0, ("down", "notice")),
        (10.0, 9.0, None),
        (9.0, 11.0, ("up", "urgent")),
        (11.0, 9.0, ("down", "notice")),
        (None, 11.0, ("up", "urgent")),
        (11.0, None, ("down", "notice")),
        (None, 9.0, None),
        (9.0, None, None),
        (11.0, 12.0, None),
        (12.0, 11.0, None),
        (None, None, None),
    ],
)
def test_the_crossing_boundary_is_the_underserved_bucket(
    before: float | None, after: float | None, expected: tuple[str, str] | None
) -> None:
    """Exactly 10 is appropriately served, so reaching it is not a crossing.

    Expectations are literals, not recomputed through ``classify_opportunity``:
    the point is that the two agree, and deriving one from the other would
    prove nothing.
    """
    assert _opportunity_crossing(before, after) == expected


def test_a_score_that_reaches_ten_is_a_change_and_not_a_crossing() -> None:
    service = _service()
    job_id = _job(service)
    outcome = service.add_outcome(job_id, STATEMENT, importance=9.0, satisfaction=9.0)
    _clear(service)

    service.update_outcome(outcome.id, {"importance": 10.0, "satisfaction": 10.0})

    assert _kinds(service) == ["outcome_scored"]


def test_a_score_that_climbs_from_ten_to_eleven_crosses_as_urgent() -> None:
    service = _service()
    job_id = _job(service)
    outcome = service.add_outcome(job_id, STATEMENT, importance=10.0, satisfaction=10.0)
    _clear(service)

    service.update_outcome(outcome.id, {"importance": 10.0, "satisfaction": 9.0})

    kinds = _kinds(service)
    assert "outcome_scored" in kinds
    crossing = next(s for s in service.list_signals() if s.kind is SignalKind.OPPORTUNITY_CROSSED)
    assert crossing.severity == "urgent"
    assert crossing.detail == "10.0 -> 11.0"


def test_a_failed_signal_rolls_back_the_job_it_announced(monkeypatch) -> None:
    """#473 step 4: entity write and its signal land together or not at all."""
    service = _service()

    def _boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError("signal store down")

    monkeypatch.setattr(service, "record_signal", _boom)
    with pytest.raises(RuntimeError, match="signal store down"):
        service.add_job(name="Ship a service")

    assert service.get_jobs() == []


def test_a_failed_stage_signal_rolls_back_the_step_update(monkeypatch) -> None:
    service = _service()
    job_id = _job(service)
    step = service.add_step(job_id, "Define", 1, allow_empty_job_map=True)

    def _boom(job_id: str) -> None:
        raise RuntimeError("signal store down")

    monkeypatch.setattr(service, "_emit_job_map_completed", _boom)
    with pytest.raises(RuntimeError, match="signal store down"):
        service.update_step(step.id, {"stage": JobStage.DEFINE.value})

    stored = service.get_step(step.id)
    assert stored is not None
    assert stored.stage is None


def test_a_failed_segment_signal_rolls_back_the_segment(monkeypatch) -> None:
    """#473 step 4: a segment and its `SEGMENT_IDENTIFIED` signal land together."""
    service = _service()
    job_id = _job(service)
    step = service.add_step(job_id, "Gather the values", 1, allow_empty_job_map=True)
    outcome_ids = [
        service.add_outcome(
            job_id,
            statement=f"Minimize the time it takes to {phrase} when the value changes",
            importance=9,
            satisfaction=2,
            step_id=step.id,
        ).id
        for phrase in ("rotate", "verify")
    ]
    segment = Segment(
        job_id=job_id,
        outcome_ids=outcome_ids,
        name="Platform engineers",
        people="Platform engineers",
        job_statement="Rotate a leaked secret without an outage",
        rationale="2 outcomes on the gather step.",
        confidence=0.75,
    )

    def _boom(*args: object, **kwargs: object) -> None:
        raise RuntimeError("signal store down")

    monkeypatch.setattr(service, "_emit_segment_signal", _boom)
    with pytest.raises(RuntimeError, match="signal store down"):
        service.save_segment(segment)

    assert service.repo.get_segment(segment.id) is None
