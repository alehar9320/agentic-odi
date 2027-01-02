"""Pin the bet disproof chain (ALH-183, ALH-212).

Readiness choices pinned here:

* A bet cannot move ``planned -> running`` without at least one committed
  disproof condition; the refusal names the missing field and writes no event.
* A condition is typed: an unsupported metric, unsupported operator, nonfinite
  threshold or blank rationale is refused, and nothing is stored.
* Conditions are editable while ``planned`` or ``running``, locked once the bet
  is ``measured``, and survive SQLite replay.
* ``evaluate_disproof`` judges each condition independently against the latest
  accepted snapshot in the bet's own measurement window. Equality is pinned for
  every operator. ``no_data`` is never reported as ``holding``.
* Evaluation is a read: it writes no snapshot, condition or status, and the same
  store and time give the same report.
* ``measure_bet`` folds the same per-condition verdicts into its result.
"""

from __future__ import annotations

from datetime import date, datetime, timezone
from typing import Any

import pytest
from agentic_odi_core.errors import ConflictError, NotFoundError, ValidationError
from agentic_odi_core.models import BetStatus, DisproofCondition
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.services import ODIService
from agentic_odi_core.sqlite_repository import SQLiteRepository

_STATEMENT = "Minimize the time it takes to publish a plugin when a release is ready"


@pytest.fixture()
def service() -> ODIService:
    return ODIService(InMemoryRepository())


def _job_with_outcome(service: ODIService):
    job = service.add_job("Publish a plugin")
    outcome = service.add_outcome(job.id, _STATEMENT, 9.0, 3.0, at="2026-01-01T00:00:00Z")
    decision = service.record_decision(
        job.id, [outcome.id], "The gap is largest", "alex", decided_at="2026-01-02T00:00:00Z"
    )
    return job, outcome, decision


def _record_bet(service: ODIService, decision_id: str, outcome_id: str):
    return service.record_bet(decision_id, outcome_id, "h", target=20.0, measure_by="2026-06-01")


def _commit_disproof(service: ODIService, bet_id: str, **overrides) -> None:
    """Commit one valid disproof condition, so a bet may move to running."""
    fields = {
        "metric": "opportunity",
        "operator": "at_or_below",
        "threshold": 11.0,
        "by_date": "2026-06-01",
        "rationale": "no movement would disprove it",
    }
    fields.update(overrides)
    service.add_disproof(bet_id, fields)


def _look(service: ODIService, bet_id: str, when: str = "2026-06-03T00:00:00+00:00"):
    return service.evaluate_disproof(
        bet_id, looked_at=datetime.fromisoformat(when.replace("Z", "+00:00"))
    )


def test_a_bet_cannot_run_without_a_disproof_condition(service: ODIService) -> None:
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    with pytest.raises(ValidationError, match="disproof"):
        service.advance_bet(bet.id, BetStatus.RUNNING)
    reread = service.get_bet(bet.id)
    assert reread is not None
    assert reread.status is BetStatus.PLANNED
    assert reread.disproof == []


def test_refused_running_transition_writes_no_event(tmp_path) -> None:
    repo = SQLiteRepository(str(tmp_path / "odi.db"))
    service = ODIService(repo)
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    before = len(repo.store.get_stream())
    with pytest.raises(ValidationError, match="disproof"):
        service.advance_bet(bet.id, BetStatus.RUNNING)
    assert len(repo.store.get_stream()) == before
    repo.close()


@pytest.mark.parametrize(
    ("operator", "observed", "expected"),
    [
        # Equality is the boundary the contract pins explicitly.
        ("below", 5.0, "holding"),
        ("below", 4.0, "disproved"),
        ("at_or_below", 5.0, "disproved"),
        ("at_or_below", 6.0, "holding"),
        ("above", 5.0, "holding"),
        ("above", 6.0, "disproved"),
        ("at_or_above", 5.0, "disproved"),
        ("at_or_above", 4.0, "holding"),
    ],
)
def test_every_operator_boundary_including_equality(
    service: ODIService, operator, observed, expected
) -> None:
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    _commit_disproof(service, bet.id, metric="importance", operator=operator, threshold=5.0)
    service.update_outcome(
        outcome.id,
        {"importance": observed, "satisfaction": 3.0},
        at="2026-06-02T00:00:00Z",
    )
    report = _look(service, bet.id)
    line = report["conditions"][0]
    assert line["observed"] == observed
    assert line["verdict"] == expected
    assert line["snapshot_id"]
    assert line["condition"]["operator"] == operator


def test_multiple_conditions_keep_their_own_identities(service: ODIService) -> None:
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    _commit_disproof(service, bet.id, metric="opportunity", operator="at_or_below", threshold=11.0)
    _commit_disproof(service, bet.id, metric="importance", operator="below", threshold=9.0)
    service.update_outcome(
        outcome.id, {"importance": 6.0, "satisfaction": 6.0}, at="2026-06-02T00:00:00Z"
    )
    report = _look(service, bet.id)
    lines = report["conditions"]
    assert [line["index"] for line in lines] == [0, 1]
    assert lines[0]["verdict"] == "disproved"  # opportunity 6 <= 11
    assert lines[1]["verdict"] == "disproved"  # importance 6 < 9
    assert lines[0]["observed"] == 6.0
    assert lines[1]["observed"] == 6.0
    assert report["summary"] == {"disproved": 2, "holding": 0, "no_data": 0}


def test_evaluate_disproof_unknown_bet_id_is_not_a_verdict(service: ODIService) -> None:
    with pytest.raises(NotFoundError):
        service.evaluate_disproof("does-not-exist")


def test_disproof_conditions_are_locked_once_measured(service: ODIService) -> None:
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    _commit_disproof(service, bet.id)
    service.advance_bet(bet.id, BetStatus.RUNNING)
    service.advance_bet(bet.id, BetStatus.MEASURED)
    with pytest.raises(ConflictError):
        _commit_disproof(service, bet.id)
    with pytest.raises(ConflictError):
        service.remove_disproof(bet.id, 0)


def test_disproof_condition_validates_metric_operator_and_rationale(service: ODIService) -> None:
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    bad_conditions: list[dict[str, Any]] = [
        {"metric": "revenue", "operator": "above", "rationale": "unsupported metric"},
        {"metric": "opportunity", "operator": "sideways", "rationale": "unsupported operator"},
        {"metric": "opportunity", "operator": "above", "rationale": "   "},
        {
            "metric": "opportunity",
            "operator": "above",
            "threshold": float("inf"),
            "rationale": "nonfinite threshold",
        },
    ]
    for fields in bad_conditions:
        payload: dict[str, Any] = {
            "metric": "opportunity",
            "operator": "above",
            "threshold": 1.0,
            "by_date": "2026-06-01",
            "rationale": "valid",
            **fields,
        }
        with pytest.raises(ValidationError):
            service.add_disproof(bet.id, payload)
    reread = service.get_bet(bet.id)
    assert reread is not None and reread.disproof == []


def test_disproof_can_be_edited_while_running(service: ODIService) -> None:
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    _commit_disproof(service, bet.id, threshold=11.0)
    service.advance_bet(bet.id, BetStatus.RUNNING)
    edited = service.add_disproof(
        bet.id,
        {
            "metric": "opportunity",
            "operator": "at_or_below",
            "threshold": 9.0,
            "by_date": "2026-06-01",
            "rationale": "sharpened before judging",
        },
        index=0,
    )
    assert edited.disproof[0].threshold == 9.0
    removed = service.remove_disproof(bet.id, 0)
    assert removed.disproof == []


def test_evaluate_disproof_is_no_data_without_an_observation(service: ODIService) -> None:
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    _commit_disproof(service, bet.id)
    report = _look(service, bet.id, "2026-06-02T00:00:00Z")
    assert report["summary"] == {"disproved": 0, "holding": 0, "no_data": 1}
    line = report["conditions"][0]
    assert line["verdict"] == "no_data"
    assert line["observed"] is None


def test_evaluate_disproof_disproves_when_the_condition_holds(service: ODIService) -> None:
    _, outcome, decision = _job_with_outcome(service)  # opportunity 12
    bet = _record_bet(service, decision.id, outcome.id)
    _commit_disproof(service, bet.id, operator="at_or_below", threshold=11.0)
    # Opportunity stays at 12: the "no movement" condition never crosses.
    service.update_outcome(outcome.id, {"satisfaction": 3.0}, at="2026-06-02T00:00:00Z")
    report = _look(service, bet.id, "2026-06-03T00:00:00Z")
    assert report["summary"]["holding"] == 1
    assert report["conditions"][0]["verdict"] == "holding"
    assert report["conditions"][0]["observed"] == 15.0

    # A later snapshot that drops the opportunity below the threshold disproves it.
    service.update_outcome(
        outcome.id, {"importance": 4.0, "satisfaction": 3.0}, at="2026-06-04T00:00:00Z"
    )
    report = _look(service, bet.id, "2026-06-05T00:00:00Z")
    assert report["summary"]["disproved"] == 1
    assert report["conditions"][0]["observed"] == 5.0


def test_evaluate_disproof_reads_the_bets_own_outcome_and_window(service: ODIService) -> None:
    _, outcome, decision = _job_with_outcome(service)
    bet = service.record_bet(decision.id, outcome.id, "h", target=20.0, measure_by="2026-06-10")
    _commit_disproof(service, bet.id, by_date="2026-06-10")
    # A snapshot before measure_by is outside the window and cannot be used.
    service.update_outcome(
        outcome.id, {"importance": 2.0, "satisfaction": 2.0}, at="2026-06-01T00:00:00Z"
    )
    report = _look(service, bet.id, "2026-06-11T00:00:00Z")
    assert report["summary"] == {"disproved": 0, "holding": 0, "no_data": 1}


def test_evaluate_disproof_writes_nothing(service: ODIService) -> None:
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    _commit_disproof(service, bet.id)
    service.update_outcome(outcome.id, {"satisfaction": 3.0}, at="2026-06-02T00:00:00Z")
    before = len(service.repo.score_snapshots)
    first = _look(service, bet.id)
    second = _look(service, bet.id)
    assert first == second
    assert len(service.repo.score_snapshots) == before
    reread = service.get_bet(bet.id)
    assert reread is not None and reread.status is BetStatus.PLANNED


def test_evaluate_disproof_treats_an_unmeasured_metric_as_no_data(service: ODIService) -> None:
    job = service.add_job("Publish a plugin")
    outcome = service.add_outcome(job.id, _STATEMENT, 9.0, None, at="2026-01-01T00:00:00Z")
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="The gap is largest",
        decided_by="alex",
        decided_at="2026-01-02T00:00:00Z",
    )
    bet = service.record_bet(
        decision.id, outcome.id, "h", target=20.0, measure_by="2026-06-01", baseline=12.0
    )
    _commit_disproof(service, bet.id, metric="satisfaction", threshold=5.0, operator="below")
    service.update_outcome(outcome.id, {"statement": _STATEMENT}, at="2026-06-02T00:00:00Z")
    # A snapshot exists in the window, but the outcome was never scored on the
    # condition's metric; that is no_data, never a comparison against None.
    report = _look(service, bet.id, "2026-06-03T00:00:00Z")
    assert report["conditions"][0]["verdict"] == "no_data"
    assert report["conditions"][0]["observed"] is None


def test_measure_bet_folds_in_disproof_verdicts(service: ODIService) -> None:
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    _commit_disproof(service, bet.id, operator="at_or_below", threshold=11.0)
    service.update_outcome(
        outcome.id, {"importance": 4.0, "satisfaction": 3.0}, at="2026-06-02T00:00:00Z"
    )
    result = service.measure_bet(bet.id, looked_at=datetime(2026, 6, 3, tzinfo=timezone.utc))
    assert result["result"] == "missed"
    assert result["observed"] == 5.0
    assert result["disproof"][0]["verdict"] == "disproved"


def test_measure_bet_respects_decreasing_and_increasing_targets(service: ODIService) -> None:
    """A target below baseline is met at or below target; at or above baseline is met at or above."""
    _, outcome, decision = _job_with_outcome(service)  # baseline = 15.0 (imp=9, sat=3)
    decreasing = service.record_bet(
        decision.id, outcome.id, "reduce gap", target=6.0, measure_by="2026-06-01"
    )
    increasing = service.record_bet(
        decision.id, outcome.id, "raise score", target=18.0, measure_by="2026-06-01"
    )
    equal_target = service.record_bet(
        decision.id, outcome.id, "hold baseline", target=15.0, measure_by="2026-06-01"
    )

    # Observed = 12.0 (imp=8, sat=4): neither target reached yet.
    service.update_outcome(
        outcome.id, {"importance": 8.0, "satisfaction": 4.0}, at="2026-06-02T00:00:00Z"
    )
    at_jun2 = datetime(2026, 6, 2, 12, tzinfo=timezone.utc)
    assert service.measure_bet(decreasing.id, looked_at=at_jun2)["result"] == "missed"
    assert service.measure_bet(increasing.id, looked_at=at_jun2)["result"] == "missed"
    assert service.measure_bet(equal_target.id, looked_at=at_jun2)["result"] == "missed"

    # Observed = 5.0 (imp=4, sat=3): decreasing target (<= 6.0) is met; others missed.
    service.update_outcome(
        outcome.id, {"importance": 4.0, "satisfaction": 3.0}, at="2026-06-03T00:00:00Z"
    )
    at_jun3 = datetime(2026, 6, 3, 12, tzinfo=timezone.utc)
    assert service.measure_bet(decreasing.id, looked_at=at_jun3)["result"] == "met"
    assert service.measure_bet(increasing.id, looked_at=at_jun3)["result"] == "missed"
    assert service.measure_bet(equal_target.id, looked_at=at_jun3)["result"] == "missed"

    # Observed = 18.0 (imp=10, sat=2): increasing (>= 18.0) and equal (>= 15.0) met; decreasing missed.
    service.update_outcome(
        outcome.id, {"importance": 10.0, "satisfaction": 2.0}, at="2026-06-04T00:00:00Z"
    )
    at_jun4 = datetime(2026, 6, 4, 12, tzinfo=timezone.utc)
    assert service.measure_bet(decreasing.id, looked_at=at_jun4)["result"] == "missed"
    assert service.measure_bet(increasing.id, looked_at=at_jun4)["result"] == "met"
    assert service.measure_bet(equal_target.id, looked_at=at_jun4)["result"] == "met"


def test_measure_bet_is_no_data_without_an_eligible_snapshot(service: ODIService) -> None:
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    _commit_disproof(service, bet.id)
    result = service.measure_bet(bet.id, looked_at=datetime(2026, 6, 3, tzinfo=timezone.utc))
    assert result["result"] == "no_data"
    assert result["observed"] is None
    assert result["disproof"][0]["verdict"] == "no_data"


def test_disproof_condition_survives_sqlite_replay(tmp_path) -> None:
    path = str(tmp_path / "disproof.db")
    repo = SQLiteRepository(path)
    service = ODIService(repo)
    _, outcome, decision = _job_with_outcome(service)
    bet = _record_bet(service, decision.id, outcome.id)
    _commit_disproof(service, bet.id, rationale="persisted before running")
    repo.commit()
    repo.close()

    replay = ODIService(SQLiteRepository(path))
    reread = replay.get_bet(bet.id)
    assert reread is not None
    assert len(reread.disproof) == 1
    assert reread.disproof[0] == DisproofCondition(
        metric="opportunity",
        operator="at_or_below",
        threshold=11.0,
        by_date=date(2026, 6, 1),
        rationale="persisted before running",
    )
    replay.repo.close()
