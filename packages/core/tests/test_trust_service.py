"""The trust read/write service paths: survey import, ranking and staleness."""

from __future__ import annotations

import pytest
from agentic_odi_core.errors import ValidationError
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.services import JobNotFoundError, ODIService


def _service_with_job() -> tuple[ODIService, str]:
    service = ODIService(InMemoryRepository())
    job = service.add_job("Publish a plugin")
    return service, job.id


def _rows(outcome_id: str, count: int, importance: float = 8.0, satisfaction: float = 4.0):
    return [
        {
            "outcome_id": outcome_id,
            "importance": importance,
            "satisfaction": satisfaction,
            "respondent_id": f"r{i}",
        }
        for i in range(count)
    ]


def test_import_survey_lands_a_mean_sample_and_band() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )

    updated = service.import_survey(_rows(outcome.id, 40, importance=8.0, satisfaction=4.0))

    landed = updated[outcome.id]
    assert landed.importance == 8.0
    assert landed.satisfaction == 4.0
    assert landed.importance_n == 40
    assert landed.score_method == "survey"
    assert landed.opportunity_low is not None
    assert landed.opportunity_high is not None
    assert landed.opportunity_score is not None
    assert landed.opportunity_low <= landed.opportunity_score <= landed.opportunity_high


def test_import_survey_band_reflects_the_real_spread() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )
    rows = [
        {
            "outcome_id": outcome.id,
            "importance": 10.0 if i % 2 else 6.0,
            "satisfaction": 2.0 if i % 2 else 8.0,
            "respondent_id": f"r{i}",
        }
        for i in range(40)
    ]

    landed = service.import_survey(rows)[outcome.id]

    # A spread-out sample must not collapse to a zero-width band.
    assert landed.opportunity_low is not None and landed.opportunity_high is not None
    assert landed.opportunity_high > landed.opportunity_low


def test_import_survey_leaves_the_store_unchanged_when_a_reference_is_unknown() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )

    with pytest.raises(ValidationError):
        service.import_survey(_rows("does-not-exist", 40))

    unchanged = service.get_outcome(outcome.id)
    assert unchanged is not None
    assert unchanged.importance == 7.0
    assert unchanged.score_method == "estimate"


def test_rank_outcomes_for_job_partitions_every_outcome() -> None:
    service, job_id = _service_with_job()
    measured = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        8.0,
        4.0,
        importance_n=40,
        satisfaction_n=40,
        score_method="survey",
    )
    thin = service.add_outcome(
        job_id,
        "Minimize the time to recover when a release ships.",
        8.0,
        4.0,
        importance_n=3,
        satisfaction_n=3,
        score_method="survey",
    )
    unscored = service.add_outcome(
        job_id,
        "Minimize the cost to debug when a build breaks.",
        8.0,
        4.0,
    )

    ranking = service.rank_outcomes_for_job(job_id)

    assert ranking["counts"] == {"measured": 1, "thin": 1, "none": 1, "total": 3}
    assert [entry["id"] for entry in ranking["sections"]["measured"]] == [measured.id]
    assert [entry["id"] for entry in ranking["sections"]["thin"]] == [thin.id]
    assert [entry["id"] for entry in ranking["sections"]["none"]] == [unscored.id]


def test_rank_outcomes_for_job_rejects_an_unknown_job() -> None:
    service, _ = _service_with_job()

    with pytest.raises(JobNotFoundError):
        service.rank_outcomes_for_job("no-such-job")


def test_a_score_edit_clears_the_stale_band() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        8.0,
        4.0,
        importance_n=40,
        satisfaction_n=40,
        score_method="survey",
    )
    banded = service.import_survey(_rows(outcome.id, 40))[outcome.id]
    assert banded.opportunity_low is not None

    edited = service.update_outcome(outcome.id, {"satisfaction": 5.0})

    assert edited.opportunity_low is None
    assert edited.opportunity_high is None
    assert edited.interval_n is None
    assert edited.opportunity_score == 11.0


def _banded_outcome_with_inputs() -> tuple[ODIService, str]:
    """An outcome with a stored band and its 40 retained paired inputs (B3/B3.1)."""
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )
    service.import_survey(_rows(outcome.id, 40, importance=8.0, satisfaction=4.0))
    return service, outcome.id


def test_a_rejected_update_does_not_delete_retained_survey_inputs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service, outcome_id = _banded_outcome_with_inputs()
    assert service.get_outcome_inputs(outcome_id) is not None
    delete_calls: list[str] = []
    real_delete = service.repo.delete_survey_input_set

    def _spy_delete(oid: str) -> bool:
        delete_calls.append(oid)
        return real_delete(oid)

    monkeypatch.setattr(service.repo, "delete_survey_input_set", _spy_delete)

    # The repository validates the merged record and raises before any write.
    with pytest.raises(ValidationError) as caught:
        service.update_outcome(outcome_id, {"importance": 9.0, "importance_n": 0})

    assert "importance_n" in str(caught.value)
    assert delete_calls == []
    unchanged = service.get_outcome(outcome_id)
    assert unchanged is not None
    assert unchanged.importance == 8.0
    assert service.get_outcome_interval(outcome_id) is not None
    inputs = service.get_outcome_inputs(outcome_id)
    assert inputs is not None
    assert len(inputs) == 40


def test_a_rejected_satisfaction_update_does_not_delete_retained_inputs(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    service, outcome_id = _banded_outcome_with_inputs()
    delete_calls: list[str] = []
    real_delete = service.repo.delete_survey_input_set

    def _spy_delete(oid: str) -> bool:
        delete_calls.append(oid)
        return real_delete(oid)

    monkeypatch.setattr(service.repo, "delete_survey_input_set", _spy_delete)

    with pytest.raises(ValidationError) as caught:
        service.update_outcome(outcome_id, {"satisfaction": 9.0, "satisfaction_n": 0})

    assert "satisfaction_n" in str(caught.value)
    assert delete_calls == []
    unchanged = service.get_outcome(outcome_id)
    assert unchanged is not None
    assert unchanged.satisfaction == 4.0
    assert service.get_outcome_interval(outcome_id) is not None
    inputs = service.get_outcome_inputs(outcome_id)
    assert inputs is not None
    assert len(inputs) == 40


def test_an_accepted_score_edit_deletes_the_retained_survey_inputs() -> None:
    service, outcome_id = _banded_outcome_with_inputs()

    service.update_outcome(outcome_id, {"importance": 9.0})

    assert service.get_outcome_interval(outcome_id) is None
    assert service.get_outcome_inputs(outcome_id) is None


def test_an_accepted_method_change_deletes_the_retained_survey_inputs() -> None:
    service, outcome_id = _banded_outcome_with_inputs()

    service.update_outcome(outcome_id, {"score_method": "import"})

    assert service.get_outcome_interval(outcome_id) is None
    assert service.get_outcome_inputs(outcome_id) is None


# --- B2.2: plan/commit service paths ------------------------------------------


def test_get_survey_import_plan_writes_nothing() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )

    plan = service.get_survey_import_plan(_rows(outcome.id, 40))

    assert plan.writable is True
    assert plan.aggregates[outcome.id].n == 40
    # The plan is a read: the store is untouched.
    unchanged = service.get_outcome(outcome.id)
    assert unchanged is not None
    assert unchanged.score_method == "estimate"


def test_commit_survey_import_refuses_an_unresolved_row() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )

    with pytest.raises(ValidationError) as excinfo:
        service.commit_survey_import([*_rows(outcome.id, 40), *_rows("ghost", 1)])

    assert "unresolved" in str(excinfo.value)
    unchanged = service.get_outcome(outcome.id)
    assert unchanged is not None
    assert unchanged.score_method == "estimate"


def test_commit_survey_import_writes_a_fully_accepted_plan() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )

    updated = service.commit_survey_import(_rows(outcome.id, 40))

    assert updated[outcome.id].importance_n == 40
    assert updated[outcome.id].score_method == "survey"


def test_commit_survey_import_accepts_a_confirmed_match() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )
    rows = [dict(row, outcome_id=outcome.id.upper()) for row in _rows(outcome.id, 40)]

    plan = service.get_survey_import_plan(rows)
    assert plan.rows[0].suggestion == outcome.id
    assert plan.writable is False

    updated = service.commit_survey_import(rows, confirmed_matches={outcome.id.upper(): outcome.id})
    assert updated[outcome.id].importance_n == 40


def test_get_outcome_interval_returns_the_stored_band_and_provenance() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )
    service.import_survey(_rows(outcome.id, 40, importance=8.0, satisfaction=4.0))

    provenance = service.get_outcome_interval(outcome.id)

    assert provenance is not None
    assert provenance.n == 40
    assert provenance.low <= provenance.high
    assert provenance.stale is False


def test_get_outcome_interval_is_none_for_an_estimate_with_no_band() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )

    assert service.get_outcome_interval(outcome.id) is None


def test_get_outcome_interval_clears_a_band_when_the_score_is_edited() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )
    service.import_survey(_rows(outcome.id, 40, importance=8.0, satisfaction=4.0))
    # A manual edit without fresh paired inputs moves the score, so the survey
    # band is cleared in the same write rather than left describing a stale
    # score.
    service.update_outcome(outcome.id, {"importance": 9.0}, note="revised")

    assert service.get_outcome_interval(outcome.id) is None


def test_get_outcome_interval_flags_a_band_whose_score_later_moved() -> None:
    service, job_id = _service_with_job()
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )
    service.import_survey(_rows(outcome.id, 40, importance=8.0, satisfaction=4.0))
    # A repository-level score write bypasses the service's band-clearing, so a
    # band can still describe a score a later snapshot moved. The read must say
    # so rather than presenting the bounds as current.
    service.repo.update_outcome(outcome.id, {"opportunity_score": 99.0})

    provenance = service.get_outcome_interval(outcome.id)

    assert provenance is not None
    assert provenance.stale is True


def _banded_outcome(service: ODIService, job_id: str):
    outcome = service.add_outcome(
        job_id,
        "Minimize the time to publish when a plugin is ready.",
        7.0,
        3.0,
    )
    service.import_survey(_rows(outcome.id, 40, importance=8.0, satisfaction=4.0))
    return service.get_outcome(outcome.id)


def test_update_echoing_a_stale_band_clears_it_when_the_score_moves() -> None:
    service, job_id = _service_with_job()
    landed = _banded_outcome(service, job_id)

    # Echoing the old band back must not pin it to a new score.
    service.update_outcome(
        landed.id,
        {
            "importance": 1.0,
            "opportunity_low": landed.opportunity_low,
            "opportunity_high": landed.opportunity_high,
        },
    )

    updated = service.get_outcome(landed.id)
    assert updated is not None
    assert updated.opportunity_low is None
    assert updated.opportunity_high is None
    assert service.get_outcome_interval(landed.id) is None


def test_update_with_only_one_supplied_endpoint_clears_the_band() -> None:
    service, job_id = _service_with_job()
    landed = _banded_outcome(service, job_id)

    service.update_outcome(
        landed.id,
        {"importance": 1.0, "opportunity_low": landed.opportunity_low},
    )

    updated = service.get_outcome(landed.id)
    assert updated is not None
    assert updated.opportunity_low is None
    assert updated.opportunity_high is None
    assert service.get_outcome_interval(landed.id) is None


def test_a_sample_count_only_change_clears_the_band() -> None:
    service, job_id = _service_with_job()
    landed = _banded_outcome(service, job_id)

    # The inputs are unchanged but the sample the band describes moved.
    service.update_outcome(landed.id, {"importance_n": 41})

    assert service.get_outcome_interval(landed.id) is None


def test_update_with_a_fresh_band_containing_the_new_score_keeps_it() -> None:
    service, job_id = _service_with_job()
    landed = _banded_outcome(service, job_id)

    service.update_outcome(
        landed.id,
        {"importance": 1.0, "opportunity_low": 0.0, "opportunity_high": 50.0},
    )

    provenance = service.get_outcome_interval(landed.id)
    assert provenance is not None
    assert (provenance.low, provenance.high) == (0.0, 50.0)
    assert provenance.stale is False


def test_get_outcome_interval_rejects_an_unknown_outcome() -> None:
    service, _job_id = _service_with_job()

    with pytest.raises(Exception) as caught:
        service.get_outcome_interval("ghost")

    assert "ghost" in str(caught.value)
