"""The real spine stages: they read and write the store, and never fabricate.

Each stage is exercised against a real SQLite store, including the two promises
that make the loop trustworthy: an unresolved id is refused rather than answered
with a placeholder, and an unmeasured value stays ``None`` rather than becoming
a zero.
"""

from __future__ import annotations

from pathlib import Path

import pytest
from agentic_odi_core import ODIService
from agentic_odi_core.factory import build_repository
from agentic_odi_core.models import Outcome
from agentic_odi_core.spine_stages import (
    SpineStageError,
    StoreBetTracker,
    StoreBriefRenderer,
    StoreDecisionRecorder,
    StoreMeasurementReader,
    StoreScoreSampler,
)


@pytest.fixture
def repo(tmp_path: Path):
    r = build_repository(str(tmp_path / "stages.db"))
    yield r
    r.close()


@pytest.fixture
def outcome(repo):
    service = ODIService(repo)
    job = service.add_job("Onboard customers")
    return service.add_outcome(
        job.id,
        "Minimize the time it takes to onboard when a customer signs up.",
        importance=9.0,
        satisfaction=4.0,
    )


def test_the_score_sampler_reads_the_outcomes_scores(repo, outcome) -> None:
    sample = StoreScoreSampler(repo).sample(outcome.id)
    assert sample.importance == 9.0
    assert sample.satisfaction == 4.0
    assert sample.opportunity_score == 14.0
    assert sample.sample_size is None  # unknown, not a fabricated zero


def test_sampler_reports_the_weakest_dimension_as_sample_size(repo) -> None:
    repo.add_outcome(
        Outcome(
            id="measured",
            job_id="j",
            statement="Minimize x",
            importance=8.0,
            satisfaction=4.0,
            importance_n=137,
            satisfaction_n=42,
            score_method="survey",
        )
    )
    sample = StoreScoreSampler(repo).sample("measured")
    assert sample.sample_size == 42


def test_sampler_reports_weakest_dimension_for_imported_scores(repo) -> None:
    repo.add_outcome(
        Outcome(
            id="imported",
            job_id="j",
            statement="Minimize x",
            importance=8.0,
            satisfaction=4.0,
            importance_n=25,
            satisfaction_n=60,
            score_method="import",
        )
    )
    assert StoreScoreSampler(repo).sample("imported").sample_size == 25


def test_sampler_sample_size_is_none_when_a_count_is_missing(repo) -> None:
    repo.add_outcome(
        Outcome(
            id="thin",
            job_id="j",
            statement="Minimize x",
            importance=8.0,
            satisfaction=4.0,
            importance_n=137,
            score_method="survey",
        )
    )
    repo.add_outcome(
        Outcome(
            id="thin-imp",
            job_id="j",
            statement="Minimize y",
            importance=8.0,
            satisfaction=4.0,
            satisfaction_n=42,
            score_method="survey",
        )
    )
    assert StoreScoreSampler(repo).sample("thin").sample_size is None
    assert StoreScoreSampler(repo).sample("thin-imp").sample_size is None


def test_sampler_sample_size_is_none_when_scores_are_missing(repo) -> None:
    repo.add_outcome(
        Outcome(
            id="unscored",
            job_id="j",
            statement="Minimize x",
            importance_n=10,
            satisfaction_n=10,
            score_method="survey",
        )
    )
    sample = StoreScoreSampler(repo).sample("unscored")
    assert sample.opportunity_score is None
    assert sample.sample_size is None


def test_sampler_sample_size_is_none_for_estimates(repo) -> None:
    repo.add_outcome(
        Outcome(
            id="est",
            job_id="j",
            statement="Minimize x",
            importance=8.0,
            satisfaction=4.0,
            importance_n=1,
            satisfaction_n=1,
            score_method="estimate",
        )
    )
    assert StoreScoreSampler(repo).sample("est").sample_size is None


def test_the_score_sampler_refuses_an_unknown_outcome(repo) -> None:
    with pytest.raises(SpineStageError):
        StoreScoreSampler(repo).sample("nope")


def test_the_brief_renderer_reports_the_opportunity_with_its_basis(repo, outcome) -> None:
    brief = StoreBriefRenderer(repo).render(outcome.id)
    figures = {figure.name: figure for figure in brief.figures}
    assert figures["opportunity_score"].value == 14.0
    assert figures["opportunity_score"].basis
    assert figures["decisions"].value == 0.0


def test_the_brief_renderer_refuses_an_unknown_subject(repo) -> None:
    with pytest.raises(SpineStageError):
        StoreBriefRenderer(repo).render("nope")


def test_the_decision_recorder_persists_and_returns_a_decision(repo, outcome) -> None:
    decision = StoreDecisionRecorder(repo).record(
        subject_id=outcome.id, choice="build", rationale="underserved"
    )
    assert repo.get_decision_record(decision.id).choice == "build"


def test_the_decision_recorder_refuses_an_unknown_subject(repo) -> None:
    with pytest.raises(SpineStageError):
        StoreDecisionRecorder(repo).record(subject_id="nope", choice="x", rationale="y")


def test_the_bet_tracker_refuses_an_unknown_decision(repo) -> None:
    with pytest.raises(SpineStageError):
        StoreBetTracker(repo).track(decision_id="nope", statement="s", metric="m")


def test_the_measurement_reader_reports_nothing_yet_for_an_unmeasured_bet(repo, outcome) -> None:
    decision = StoreDecisionRecorder(repo).record(
        subject_id=outcome.id, choice="build", rationale="why"
    )
    bet = StoreBetTracker(repo).track(
        decision_id=decision.id, statement="activation rises", metric="activation"
    )
    measurement = StoreMeasurementReader(repo).measure(bet.id)
    assert measurement.metric == "activation"
    assert measurement.value is None


def test_the_measurement_reader_refuses_an_unknown_bet(repo) -> None:
    with pytest.raises(SpineStageError):
        StoreMeasurementReader(repo).measure("nope")


def test_the_loop_persists_across_a_reopen(tmp_path: Path) -> None:
    path = str(tmp_path / "loop.db")
    repo = build_repository(path)
    service = ODIService(repo)
    job = service.add_job("Onboard customers")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time it takes to onboard when a customer signs up.",
        importance=9.0,
        satisfaction=4.0,
    )
    decision = StoreDecisionRecorder(repo).record(
        subject_id=outcome.id, choice="build", rationale="underserved"
    )
    bet = StoreBetTracker(repo).track(
        decision_id=decision.id, statement="activation rises", metric="activation"
    )
    repo.close()

    reopened = build_repository(path)
    reloaded_decision = reopened.get_decision_record(decision.id)
    reloaded_bet = reopened.get_bet_record(bet.id)
    assert reloaded_decision is not None and reloaded_decision.subject_id == outcome.id
    assert reloaded_bet is not None and reloaded_bet.decision_id == decision.id
    reopened.close()
