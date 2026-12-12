"""Tests for the core ODIService layer."""

from __future__ import annotations

import pytest
from agentic_odi_core.evaluation import classify_opportunity
from agentic_odi_core.models import (
    BusinessImpactCategory,
    BusinessValue,
    CandidateSolution,
    CandidateStatus,
    CustomerValue,
    Direction,
    Job,
    Outcome,
)
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.services import (
    CandidateNotFoundError,
    CustomerOutcomeNotFoundError,
    EvidenceNotFoundError,
    JobNotFoundError,
    ODIService,
    OutcomeNotFoundError,
    StepNotFoundError,
    ValidationError,
    ValueOutOfRangeError,
)
from agentic_odi_core.sqlite_repository import SQLiteRepository


@pytest.fixture
def service() -> ODIService:
    return ODIService(InMemoryRepository())


def _customer_value() -> CustomerValue:
    return CustomerValue(
        direction=Direction.MINIMIZE,
        unit_of_measure="minutes",
        object_of_control="time to onboard a customer",
        statement="Minimize the time it takes to onboard a customer when they sign up",
        importance=8.0,
        satisfaction=4.0,
    )


def _business_value() -> BusinessValue:
    return BusinessValue(
        category=BusinessImpactCategory.REVENUE_GROWTH,
        statement="Increase expansion revenue",
    )


def test_add_and_get_job(service: ODIService) -> None:
    job = service.add_job("Onboard customers", description="Reduce time to first value")
    assert service.get_job(job.id) == job
    assert service.get_jobs() == [job]


def test_get_job_returns_none_for_unknown_id(service: ODIService) -> None:
    assert service.get_job("missing") is None


def test_job_map_is_sorted_by_order(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    service.add_outcome(
        job.id,
        "Minimize the time it takes to onboard a customer when releasing",
        importance=8.0,
        satisfaction=4.0,
    )
    service.add_step(job.id, "second", order=2)
    service.add_step(job.id, "first", order=1)
    assert [step.name for step in service.get_job_map(job.id)] == ["first", "second"]


def test_add_step_accepts_every_job_map_stage(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=5.0,
        satisfaction=5.0,
    )

    for order in range(1, 9):
        step = service.add_step(job.id, f"stage {order}", order=order)
        assert step.order == order

    assert [step.order for step in service.get_job_map(job.id)] == list(range(1, 9))


def test_customer_outcome_unlocks_job_map_creation(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    service.add_customer_outcome(
        job.id,
        _customer_value(),
        _business_value(),
    )

    step = service.add_step(job.id, "Prepare", order=1)

    assert step.name == "Prepare"


@pytest.mark.parametrize("order", [0, -1, 9, 42])
def test_add_step_rejects_orders_outside_the_job_map(service: ODIService, order: int) -> None:
    job = service.add_job("Onboard customers")

    with pytest.raises(ValueOutOfRangeError, match="between 1 and 8"):
        service.add_step(job.id, "off-map", order=order)

    assert service.get_job_map(job.id) == []


def test_add_outcome_computes_opportunity_score(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=8.0,
        satisfaction=4.0,
    )
    assert outcome.opportunity_score == 12.0
    assert service.get_outcomes(job.id) == [outcome]


def test_add_outcome_with_balanced_scores_has_base_opportunity_score(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=5.0,
        satisfaction=5.0,
    )
    assert outcome.opportunity_score == 5.0


@pytest.mark.parametrize(("importance", "satisfaction"), [(0.5, 5.0), (5.0, 11.0)])
def test_add_outcome_rejects_out_of_range_scores(
    service: ODIService, importance: float, satisfaction: float
) -> None:
    job = service.add_job("Onboard customers")
    with pytest.raises(ValueOutOfRangeError):
        service.add_outcome(
            job.id,
            "Minimize the time to onboard a customer when they sign up",
            importance=importance,
            satisfaction=satisfaction,
        )


def test_add_outcome_rejects_an_estimate_with_a_count(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    with pytest.raises(ValueOutOfRangeError):
        service.add_outcome(
            job.id,
            "Minimize the time to onboard a customer when they sign up",
            importance=8.0,
            satisfaction=6.0,
            importance_n=40,
        )


def test_add_outcome_accepts_a_survey_with_counts(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=8.0,
        satisfaction=6.0,
        importance_n=40,
        satisfaction_n=40,
        score_method="survey",
    )
    assert outcome.importance_n == 40
    assert outcome.satisfaction_n == 40
    assert outcome.score_method == "survey"


def test_update_switching_survey_to_estimate_validates_the_whole_record(
    service: ODIService,
) -> None:
    job = service.add_job("Onboard customers")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=8.0,
        satisfaction=6.0,
        importance_n=40,
        satisfaction_n=40,
        score_method="survey",
    )
    with pytest.raises(ValueOutOfRangeError):
        service.update_outcome(outcome.id, {"score_method": "estimate"})


def test_update_clearing_a_count_keeps_the_method(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=8.0,
        satisfaction=6.0,
        importance_n=40,
        satisfaction_n=40,
        score_method="survey",
    )
    updated = service.update_outcome(outcome.id, {"importance_n": None})
    assert updated.importance_n is None
    assert updated.satisfaction_n == 40
    assert updated.score_method == "survey"


def test_get_outcomes_defaults_to_the_biggest_opportunities_first(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    low = "Minimize the time to onboard when a customer is new"
    high = "Maximize the number of customers onboarded when the team is small"
    served = "Minimize the number of support steps when a rollout starts"
    service.add_outcome(job.id, low, importance=4.0, satisfaction=4.0)  # 4
    service.add_outcome(job.id, high, importance=9.0, satisfaction=3.0)  # 15
    service.add_outcome(job.id, served, importance=6.0, satisfaction=2.0)  # 10

    assert [o.statement for o in service.get_outcomes(job.id)] == [high, served, low]


def test_get_outcomes_can_keep_insertion_order(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    low = "Minimize the time to onboard when a customer is new"
    high = "Maximize the number of customers onboarded when the team is small"
    service.add_outcome(job.id, low, importance=4.0, satisfaction=4.0)
    service.add_outcome(job.id, high, importance=9.0, satisfaction=3.0)

    assert [o.statement for o in service.get_outcomes(job.id, sort="insertion")] == [
        low,
        high,
    ]


def test_get_outcomes_rejects_an_unknown_sort(service: ODIService) -> None:
    job = service.add_job("Onboard customers")

    with pytest.raises(ValueError, match="Unknown outcome sort"):
        service.get_outcomes(job.id, sort="statement")


def test_customer_outcome_crud(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    created = service.add_customer_outcome(job.id, _customer_value(), _business_value())
    assert service.get_customer_outcome(created.id) == created
    assert service.list_customer_outcomes(job.id) == [created]

    updated = service.update_customer_outcome(
        created.id,
        {
            "business_value": {
                "category": "cost_reduction",
                "statement": "Reduce support cost",
            }
        },
    )
    assert updated.business_value.statement == "Reduce support cost"

    service.delete_customer_outcome(created.id)
    assert service.list_customer_outcomes(job.id) == []


def test_customer_outcome_not_found_errors(service: ODIService) -> None:
    with pytest.raises(CustomerOutcomeNotFoundError):
        service.get_customer_outcome("missing")
    with pytest.raises(CustomerOutcomeNotFoundError):
        service.update_customer_outcome("missing", {})
    with pytest.raises(CustomerOutcomeNotFoundError):
        service.delete_customer_outcome("missing")


def test_job_not_found_error_exposes_the_job_id() -> None:
    error = JobNotFoundError("job-1")

    assert error.job_id == "job-1"
    assert str(error) == "job not found: job-1"


def test_add_customer_outcome_accepts_dict_payloads(service: ODIService) -> None:
    job = service.add_job("Onboard customers")
    service.add_outcome(
        job.id,
        "Minimize the time it takes to onboard a customer when releasing",
        importance=8.0,
        satisfaction=4.0,
    )
    step = service.add_step(job.id, "Prepare", order=1)

    outcome = service.add_customer_outcome(
        job.id,
        {
            "direction": "minimize",
            "unit_of_measure": "minutes",
            "object_of_control": "time to onboard a customer",
            "statement": "Minimize the time it takes to onboard a customer",
            "importance": 8.0,
            "satisfaction": 4.0,
        },
        {
            "category": "revenue_growth",
            "statement": "Increase expansion revenue",
        },
        step_id=step.id,
    )

    assert outcome.customer_value.opportunity_score == 12.0
    assert outcome.business_value.category == BusinessImpactCategory.REVENUE_GROWTH
    assert outcome.step_id == step.id


def test_compute_opportunity_delegates_to_the_model(service: ODIService) -> None:
    assert service.compute_opportunity(8.0, 4.0) == 12.0


def test_add_step_requires_existing_job(service: ODIService) -> None:
    with pytest.raises(JobNotFoundError):
        service.add_step("missing", "Step", order=1)


def test_add_outcome_requires_existing_job_and_step(service: ODIService) -> None:
    job = service.add_job("Job")
    with pytest.raises(JobNotFoundError):
        service.add_outcome("missing", "Min x", importance=5.0, satisfaction=5.0)
    with pytest.raises(StepNotFoundError):
        service.add_outcome(job.id, "Min x", importance=5.0, satisfaction=5.0, step_id="missing")


def test_add_outcome_rejects_a_step_from_another_job(service: ODIService) -> None:
    job_a = service.add_job("Job A")
    job_b = service.add_job("Job B")
    step_b = service.add_step(job_b.id, "B step", order=1, allow_empty_job_map=True)

    with pytest.raises(ValidationError, match="step_id does not belong to job_id"):
        service.add_outcome(
            job_a.id,
            "Minimize the time to onboard a customer when they sign up",
            importance=5.0,
            satisfaction=5.0,
            step_id=step_b.id,
        )


def test_add_customer_outcome_rejects_a_step_from_another_job(service: ODIService) -> None:
    job_a = service.add_job("Job A")
    job_b = service.add_job("Job B")
    step_b = service.add_step(job_b.id, "B step", order=1, allow_empty_job_map=True)

    with pytest.raises(ValidationError, match="step_id does not belong to job_id"):
        service.add_customer_outcome(
            job_a.id, _customer_value(), _business_value(), step_id=step_b.id
        )


def test_add_outcome_accepts_a_step_of_its_own_job(service: ODIService) -> None:
    job = service.add_job("Job")
    step = service.add_step(job.id, "Step", order=1, allow_empty_job_map=True)

    outcome = service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=5.0,
        satisfaction=5.0,
        step_id=step.id,
    )

    assert outcome.step_id == step.id


def test_update_outcome_recomputes_opportunity_score(service: ODIService) -> None:
    job = service.add_job("Job")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to ship a release when the build is green",
        importance=5.0,
        satisfaction=5.0,
    )
    assert outcome.opportunity_score == 5.0
    updated = service.update_outcome(outcome.id, {"importance": 8.0})
    assert updated.opportunity_score == 11.0
    updated2 = service.update_outcome(outcome.id, {"satisfaction": 2.0})
    assert updated2.opportunity_score == 14.0


def test_update_outcome_rejects_out_of_range_scores(service: ODIService) -> None:
    job = service.add_job("Job")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to ship a release when the build is green",
        importance=5.0,
        satisfaction=5.0,
    )
    with pytest.raises(ValueOutOfRangeError):
        service.update_outcome(outcome.id, {"importance": 99})
    stored = service.get_outcome(outcome.id)
    assert stored is not None
    assert stored.importance == 5.0


def test_job_crud_and_cascade(service: ODIService) -> None:
    job = service.add_job("Job")
    service.add_outcome(
        job.id,
        "Minimize the time it takes to deploy when releasing",
        importance=5.0,
        satisfaction=5.0,
    )
    service.add_step(job.id, "Step", order=1)
    assert service.update_job(job.id, {"name": "Renamed"}).name == "Renamed"
    assert service.get_step(service.get_job_map(job.id)[0].id) is not None
    service.delete_job(job.id)
    assert service.get_job(job.id) is None
    assert service.get_job_map(job.id) == []
    with pytest.raises(JobNotFoundError):
        service.delete_job(job.id)


def test_update_unknown_ids_raise(service: ODIService) -> None:
    with pytest.raises(JobNotFoundError):
        service.update_job("missing", {"name": "x"})
    with pytest.raises(StepNotFoundError):
        service.update_step("missing", {"name": "x"})
    with pytest.raises(OutcomeNotFoundError):
        service.update_outcome("missing", {"statement": "x"})


def test_add_evidence_resolves_and_validates_links(service: ODIService) -> None:
    job = service.add_job("Job")
    service.add_outcome(
        job.id,
        "Minimize the time it takes to deploy when releasing",
        importance=8.0,
        satisfaction=4.0,
    )
    step = service.add_step(job.id, "S", order=1)
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to ship a release when the build is green",
        importance=8.0,
        satisfaction=4.0,
        step_id=step.id,
    )

    evidence = service.add_evidence(
        source_name="gong",
        source_kind="mcp",
        name="quote",
        content="Lost hours",
        step_id=step.id,
        outcome_id=outcome.id,
    )

    assert evidence.job_id == job.id
    assert service.list_evidence(job_id=job.id) == [evidence]
    with pytest.raises(StepNotFoundError):
        service.add_evidence("s", "mcp", "n", "c", step_id="missing")
    with pytest.raises(OutcomeNotFoundError):
        service.add_evidence("s", "mcp", "n", "c", outcome_id="missing")


def test_evidence_delete_and_promote(service: ODIService) -> None:
    evidence = service.add_evidence(
        source_name="gong",
        source_kind="rest",
        item_type="tool_result",
        name="quote",
        content="Lost 2 hours on deploy",
        confidence="verified",
    )

    job = service.promote_evidence(evidence.id, "job")
    assert isinstance(job, Job)
    assert job.name == "quote"

    outcome = service.promote_evidence(
        evidence.id,
        "outcome",
        job_id=job.id,
        statement="Minimize the time to review a quote when feedback arrives",
        importance=8,
        satisfaction=4,
    )
    assert isinstance(outcome, Outcome)
    assert outcome.statement == "Minimize the time to review a quote when feedback arrives"
    assert outcome.opportunity_score == 12.0
    #: Promotion is idempotent: re-promoting returns the same outcome, and the
    #: evidence now links back to it instead of being promoted twice.
    assert service.promote_evidence(evidence.id, "outcome").id == outcome.id
    with pytest.raises(ValueError):
        service.promote_evidence(evidence.id, "solution")

    service.delete_evidence(evidence.id)
    with pytest.raises(EvidenceNotFoundError):
        service.delete_evidence(evidence.id)
    with pytest.raises(EvidenceNotFoundError):
        service.promote_evidence(evidence.id, "job")


def test_add_evidence_deduplicates_by_fingerprint(service: ODIService) -> None:
    job = service.add_job("Job")
    first = service.add_evidence(
        source_name="gong",
        source_kind="mcp",
        name="quote",
        content="Lost hours",
        job_id=job.id,
    )
    second = service.add_evidence(
        source_name="gong",
        source_kind="mcp",
        name="quote",
        content="Lost hours",
        job_id=job.id,
    )
    #: Same quote imported twice resolves to the one evidence record.
    assert second.id == first.id
    assert service.list_evidence(job_id=job.id) == [first]


def test_evidence_fingerprint_distinguishes_boundary_shifted_fields() -> None:
    from agentic_odi_core.repository import compute_evidence_fingerprint

    first = compute_evidence_fingerprint(
        "manual", "src", "name", "content|https://x", "https://y", None
    )
    second = compute_evidence_fingerprint(
        "manual", "src", "name", "content", "https://x|https://y", None
    )

    assert first != second
    # Preserved equivalences: url None == "", raw None == {}.
    assert compute_evidence_fingerprint(
        "manual", "src", "name", "content", None, None
    ) == compute_evidence_fingerprint("manual", "src", "name", "content", "", {})


def test_add_evidence_does_not_dedupe_boundary_shifted_records(service: ODIService) -> None:
    job = service.add_job("Job")
    first = service.add_evidence(
        source_name="src",
        source_kind="manual",
        name="name",
        content="content|https://x",
        url="https://y",
        job_id=job.id,
    )
    second = service.add_evidence(
        source_name="src",
        source_kind="manual",
        name="name",
        content="content",
        url="https://x|https://y",
        job_id=job.id,
    )

    assert second.id != first.id
    assert len(service.list_evidence(job_id=job.id)) == 2


def test_add_evidence_different_content_is_not_deduplicated(service: ODIService) -> None:
    job = service.add_job("Job")
    first = service.add_evidence(
        source_name="gong",
        source_kind="mcp",
        name="quote",
        content="Lost hours",
        job_id=job.id,
    )
    second = service.add_evidence(
        source_name="gong",
        source_kind="mcp",
        name="quote",
        content="Different hours",
        job_id=job.id,
    )
    assert second.id != first.id
    assert len(service.list_evidence(job_id=job.id)) == 2


def test_promote_evidence_is_idempotent_and_links_back(service: ODIService) -> None:
    job = service.add_job("Job")
    evidence = service.add_evidence(
        source_name="gong",
        source_kind="mcp",
        name="quote",
        content="Lost hours",
        job_id=job.id,
    )
    outcome = service.promote_evidence(
        evidence.id,
        "outcome",
        job_id=job.id,
        statement="Minimize the time to rotate secrets when deploying",
        importance=8.0,
        satisfaction=4.0,
    )
    #: The evidence row now points back at the outcome.
    linked = service.get_evidence(evidence.id)
    assert linked is not None
    assert linked.outcome_id == outcome.id
    #: Re-promoting the same evidence returns the existing outcome, not a copy.
    again = service.promote_evidence(
        evidence.id,
        "outcome",
        job_id=job.id,
        statement="Minimize the time to rotate secrets when deploying",
        importance=8.0,
        satisfaction=4.0,
    )
    assert again.id == outcome.id
    assert service.get_outcomes(job.id) == [outcome]


def test_delete_outcome_unlinks_evidence(service: ODIService) -> None:
    job = service.add_job("Job")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to review a quote when feedback arrives",
        importance=5.0,
        satisfaction=5.0,
    )
    evidence = service.add_evidence(
        source_name="gong",
        source_kind="mcp",
        name="quote",
        content="Lost hours",
        job_id=job.id,
        outcome_id=outcome.id,
    )
    service.delete_outcome(outcome.id)
    #: Evidence survives the outcome's removal; the link is nulled.
    stored = service.get_evidence(evidence.id)
    assert stored is not None
    assert stored.outcome_id is None


def test_an_unscored_outcome_is_still_unscored_after_reopening_the_store(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    service = ODIService(SQLiteRepository(db_path=db))
    job = service.add_job("Rotate a leaked secret")
    captured = service.add_outcome(
        job.id,
        "Minimize the time it takes to rotate the secret when it leaks",
    )

    reopened = ODIService(SQLiteRepository(db_path=db))
    outcome = reopened.get_outcome(captured.id)

    assert outcome is not None
    assert outcome.importance is None
    assert outcome.satisfaction is None
    assert outcome.opportunity_score is None
    assert classify_opportunity(outcome.opportunity_score) == "unscored"


def test_clearing_both_ratings_reads_the_same_as_never_having_scored(tmp_path) -> None:
    db = str(tmp_path / "odi.db")
    service = ODIService(SQLiteRepository(db_path=db))
    job = service.add_job("Rotate a leaked secret")
    never = service.add_outcome(
        job.id,
        "Minimize the number of missed values after rotation",
    )
    cleared = service.update_outcome(
        service.add_outcome(
            job.id,
            "Minimize the time it takes to verify the new value when deploying",
            importance=9.0,
            satisfaction=2.0,
        ).id,
        {"importance": None, "satisfaction": None},
    )

    reopened = ODIService(SQLiteRepository(db_path=db))
    for outcome_id in (never.id, cleared.id):
        outcome = reopened.get_outcome(outcome_id)
        assert outcome is not None
        assert (outcome.importance, outcome.satisfaction, outcome.opportunity_score) == (
            None,
            None,
            None,
        )
        assert classify_opportunity(outcome.opportunity_score) == "unscored"


def test_list_candidate_solutions_empty(service: ODIService) -> None:
    assert service.list_candidate_solutions() == []


def test_list_candidate_solutions_returns_added(service: ODIService) -> None:
    from agentic_odi_core.models import CandidateSolution

    service.repo.add_candidate(
        CandidateSolution(title="Guided setup", hypothesis="Reduces time to first value")
    )
    service.repo.add_candidate(
        CandidateSolution(title="Video tutorial", hypothesis="Self-serve onboarding")
    )

    solutions = service.list_candidate_solutions()
    assert len(solutions) == 2
    titles = {s.title for s in solutions}
    assert titles == {"Guided setup", "Video tutorial"}


def test_update_candidate_solution_changes_status(service: ODIService) -> None:
    from agentic_odi_core.models import CandidateSolution, CandidateStatus

    created = service.repo.add_candidate(
        CandidateSolution(title="Guided setup", hypothesis="Reduces time to first value")
    )

    updated = service.update_candidate_solution(created.id, {"status": CandidateStatus.ACCEPTED})
    assert updated.status == CandidateStatus.ACCEPTED


def test_update_candidate_solution_unknown_raises(service: ODIService) -> None:
    from agentic_odi_core.services import CandidateNotFoundError

    with pytest.raises(CandidateNotFoundError):
        service.update_candidate_solution("missing", {"status": "accepted"})


def test_list_candidate_solutions_filters_by_job(service: ODIService) -> None:
    job1 = service.add_job("Job 1")
    job2 = service.add_job("Job 2")
    outcome1 = service.add_outcome(
        job1.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=9.0,
        satisfaction=2.0,
    )
    outcome2 = service.add_outcome(
        job2.id,
        "Minimize the time to deploy a release when the build is green",
        importance=8.0,
        satisfaction=3.0,
    )

    sol1 = service.repo.add_candidate(
        CandidateSolution(
            title="Solution 1",
            hypothesis="Hypothesis 1",
            outcome_ids=[outcome1.id],
            status=CandidateStatus.PROPOSED,
        )
    )
    sol2 = service.repo.add_candidate(
        CandidateSolution(
            title="Solution 2",
            hypothesis="Hypothesis 2",
            outcome_ids=[outcome2.id],
            status=CandidateStatus.PROPOSED,
        )
    )

    # Filter by job1 - should only return sol1
    solutions = service.list_candidate_solutions(job_id=job1.id)
    assert len(solutions) == 1
    assert solutions[0].id == sol1.id

    # Filter by job2 - should only return sol2
    solutions = service.list_candidate_solutions(job_id=job2.id)
    assert len(solutions) == 1
    assert solutions[0].id == sol2.id


def test_list_candidate_solutions_filters_by_status(service: ODIService) -> None:
    job = service.add_job("Job")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=9.0,
        satisfaction=2.0,
    )

    sol1 = service.repo.add_candidate(
        CandidateSolution(
            title="Solution 1",
            hypothesis="Hypothesis 1",
            outcome_ids=[outcome.id],
            status=CandidateStatus.PROPOSED,
        )
    )
    service.repo.add_candidate(
        CandidateSolution(
            title="Solution 2",
            hypothesis="Hypothesis 2",
            outcome_ids=[outcome.id],
            status=CandidateStatus.ACCEPTED,
        )
    )

    solutions = service.list_candidate_solutions(job_id=job.id, status=CandidateStatus.PROPOSED)
    assert len(solutions) == 1
    assert solutions[0].id == sol1.id


def test_list_candidate_solutions_pagination(service: ODIService) -> None:
    job = service.add_job("Job")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=9.0,
        satisfaction=2.0,
    )

    for i in range(5):
        service.repo.add_candidate(
            CandidateSolution(
                title=f"Solution {i}",
                hypothesis=f"Hypothesis {i}",
                outcome_ids=[outcome.id],
                status=CandidateStatus.PROPOSED,
            )
        )

    solutions = service.list_candidate_solutions(job_id=job.id, limit=2, offset=1)
    assert len(solutions) == 2


def test_list_candidate_solutions_unknown_job_raises(service: ODIService) -> None:
    with pytest.raises(JobNotFoundError):
        service.list_candidate_solutions(job_id="missing")


def test_list_candidate_solutions_rejects_unknown_status(service: ODIService) -> None:
    with pytest.raises(ValidationError, match="Valid values"):
        service.list_candidate_solutions(status="invalid")


def test_list_candidate_solutions_accepts_a_status_string(service: ODIService) -> None:
    service.repo.add_candidate(
        CandidateSolution(title="Accepted", hypothesis="H", status=CandidateStatus.ACCEPTED)
    )
    service.repo.add_candidate(
        CandidateSolution(title="Proposed", hypothesis="H", status=CandidateStatus.PROPOSED)
    )

    solutions = service.list_candidate_solutions(status="accepted")

    assert [s.title for s in solutions] == ["Accepted"]


def test_update_candidate_solution_empty_update_raises(service: ODIService) -> None:
    job = service.add_job("Job")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=9.0,
        satisfaction=2.0,
    )
    sol = service.repo.add_candidate(
        CandidateSolution(
            title="Solution",
            hypothesis="Hypothesis",
            outcome_ids=[outcome.id],
            status=CandidateStatus.PROPOSED,
        )
    )
    with pytest.raises(ValidationError, match="requires at least one field"):
        service.update_candidate_solution(sol.id, {})


def test_update_candidate_solution_invalid_status_raises(service: ODIService) -> None:
    job = service.add_job("Job")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=9.0,
        satisfaction=2.0,
    )
    sol = service.repo.add_candidate(
        CandidateSolution(
            title="Solution",
            hypothesis="Hypothesis",
            outcome_ids=[outcome.id],
            status=CandidateStatus.PROPOSED,
        )
    )
    with pytest.raises(ValidationError, match="unknown candidate solution status"):
        service.update_candidate_solution(sol.id, {"status": "invalid"})


def test_update_candidate_solution_not_found_raises(service: ODIService) -> None:
    with pytest.raises(CandidateNotFoundError):
        service.update_candidate_solution("missing", {"title": "New Title"})


def test_update_candidate_solution_updates_fields(service: ODIService) -> None:
    job = service.add_job("Job")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time to onboard a customer when they sign up",
        importance=9.0,
        satisfaction=2.0,
    )
    sol = service.repo.add_candidate(
        CandidateSolution(
            title="Solution",
            hypothesis="Hypothesis",
            outcome_ids=[outcome.id],
            status=CandidateStatus.PROPOSED,
        )
    )

    updated = service.update_candidate_solution(
        sol.id, {"status": CandidateStatus.ACCEPTED.value, "title": "New Title"}
    )
    assert updated.id == sol.id
    assert updated.status == CandidateStatus.ACCEPTED
    assert updated.title == "New Title"
    assert updated.hypothesis == "Hypothesis"  # unchanged


# Additional tests from main branch, adapted to use list_candidate_solutions/update_candidate_solution
def _add_solution(
    service: ODIService, title: str, outcome_ids: list[str], status: str = "proposed"
) -> CandidateSolution:
    return service.repo.add_candidate(
        CandidateSolution(
            title=title,
            hypothesis=f"{title} serves the job",
            outcome_ids=outcome_ids,
            status=status,
        )
    )


def test_list_candidate_solutions_narrows_by_job_outcomes_not_by_a_stored_column(
    service: ODIService,
) -> None:
    served_job = service.add_job("Onboard a customer")
    other_job = service.add_job("Renew a contract")
    served = service.add_outcome(
        served_job.id, "Minimize the time it takes to onboard when signing up"
    )
    elsewhere = service.add_outcome(other_job.id, "Minimize the cost of renewal when the term ends")

    inside = _add_solution(service, "Guided setup", [served.id])
    outside = _add_solution(service, "Renewal reminder", [elsewhere.id])
    _add_solution(service, "Both jobs", [served.id, elsewhere.id], status="accepted")

    titles = [solution.title for solution in service.list_candidate_solutions(job_id=served_job.id)]
    assert titles == ["Both jobs", "Guided setup"]
    assert outside.id not in {
        solution.id for solution in service.list_candidate_solutions(job_id=served_job.id)
    }
    assert inside.id in {solution.id for solution in service.list_candidate_solutions()}
    assert [s.title for s in service.list_candidate_solutions(status="accepted")] == ["Both jobs"]


def test_list_candidate_solutions_rejects_negative_limit_and_offset(service: ODIService) -> None:
    _add_solution(service, "Guided setup", [])

    with pytest.raises(ValueError, match="limit must be >= 0"):
        service.list_candidate_solutions(limit=-1)
    with pytest.raises(ValueError, match="offset must be >= 0"):
        service.list_candidate_solutions(offset=-1)


def test_list_candidate_solutions_zero_limit_is_empty(service: ODIService) -> None:
    _add_solution(service, "Guided setup", [])

    assert service.list_candidate_solutions(limit=0) == []


def test_update_candidate_solution_persists_the_transition_and_refuses_bad_input(
    service: ODIService,
) -> None:
    job = service.add_job("Onboard a customer")
    outcome = service.add_outcome(job.id, "Minimize the time it takes to onboard when signing up")
    solution = _add_solution(service, "Guided setup", [outcome.id])

    updated = service.update_candidate_solution(solution.id, {"status": "accepted"})
    assert updated.status == CandidateStatus.ACCEPTED
    assert service.list_candidate_solutions(status="accepted")[0].id == solution.id

    with pytest.raises(ValidationError) as unknown_status:
        service.update_candidate_solution(solution.id, {"status": "shipped"})
    assert "accepted" in str(unknown_status.value)
    with pytest.raises(ValidationError):
        service.update_candidate_solution(solution.id, {})
    with pytest.raises(CandidateNotFoundError):
        service.update_candidate_solution("missing-solution", {"status": "accepted"})
