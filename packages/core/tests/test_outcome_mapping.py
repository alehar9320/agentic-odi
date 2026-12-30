"""Tests for the evidence-to-outcome proposal engine (issue #80)."""

from __future__ import annotations

import pytest
from agentic_odi_core.mapping import (
    HeuristicProposalStrategy,
    OutcomeProposal,
    ProposalStatus,
)
from agentic_odi_core.models import Direction, Evidence, Job, JobStage, Step


def _evidence(**overrides) -> Evidence:
    data = dict(
        id="e1",
        source_name="gong",
        source_kind="mcp",
        item_type="manual",
        name="Q3 call",
        content="It takes too long to rotate production secrets before the next deploy.",
    )
    data.update(overrides)
    return Evidence(**data)


def _job(name: str, description: str | None = None, job_id: str = "j1") -> Job:
    return Job(id=job_id, name=name, description=description)


def _step(
    name: str, step_id: str = "s1", job_id: str = "j1", stage: JobStage | None = None
) -> Step:
    return Step(id=step_id, job_id=job_id, name=name, order=1, stage=stage)


def test_proposal_model_roundtrips():
    proposal = OutcomeProposal(
        evidence_id="e1",
        job_id="j1",
        step_id="s1",
        statement="Minimize the time it takes to rotate production secrets before the next deploy.",
        direction=Direction.MINIMIZE,
        unit_of_measure="time",
        object_of_control="production secrets",
        contextual_clarifier="before the next deploy",
        importance=8.0,
        satisfaction=3.0,
        confidence=0.7,
        rationale="test rationale",
        quote="It takes too long to rotate production secrets.",
        source_name="gong",
        status=ProposalStatus.PROPOSED,
    )
    data = proposal.model_dump()
    restored = OutcomeProposal.model_validate(data)
    assert restored.id == proposal.id
    assert restored.status == ProposalStatus.PROPOSED
    assert restored.direction == Direction.MINIMIZE


def test_proposal_status_values():
    assert ProposalStatus.PROPOSED == "proposed"
    assert ProposalStatus.APPROVED == "approved"
    assert ProposalStatus.REJECTED == "rejected"
    assert ProposalStatus.EDITED == "edited"


def test_object_of_control_prefers_the_action_verb_phrase():
    extract = HeuristicProposalStrategy._find_object_of_control
    assert extract("rotate production secrets before the next deploy") == "production secrets"
    assert (
        extract("fix the invoice reconciliation when the batch fails") == "invoice reconciliation"
    )


def test_object_of_control_falls_back_to_the_noun_phrase():
    extract = HeuristicProposalStrategy._find_object_of_control
    assert extract("the quarterly report.") == "quarterly report"
    assert extract("nothing recognizable here") is None


def test_linked_evidence_routes_to_its_own_job():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Unrelated name", description="nothing shared")]
    evidence = _evidence(
        name="Ticket 41",
        content="It takes too long to rotate production secrets before the next deploy.",
        job_id="j1",
    )

    assert strategy._route_to_job(evidence, jobs) == ("j1", jobs[0])


def test_evidence_linked_to_a_missing_job_is_unmatched_not_rerouted():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Rotate production secrets")]
    evidence = _evidence(job_id="job-A-MISSING")

    assert strategy._route_to_job(evidence, jobs) == (None, None)
    proposal = strategy.propose(evidence, jobs, [_step("Rotate production secrets")])
    assert proposal is not None and proposal.job_id is None


def test_explicit_step_is_honored_over_lexical_overlap():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Rotate production secrets")]
    steps = [
        _step("Unrelated zebra gardening", step_id="sA"),
        _step("Rotate production secrets", step_id="sB"),
    ]
    evidence = _evidence(job_id="j1", step_id="sA")

    proposal = strategy.propose(evidence, jobs, steps)
    assert proposal is not None and proposal.step_id == "sA"


def test_explicit_step_from_another_job_is_not_substituted():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Rotate production secrets")]
    steps = [
        _step("Other job step", step_id="sX", job_id="other-job"),
        _step("Rotate production secrets", step_id="sB"),
    ]
    evidence = _evidence(job_id="j1", step_id="sX")

    proposal = strategy.propose(evidence, jobs, steps)
    assert proposal is not None and proposal.step_id is None


def test_explicit_missing_step_is_not_substituted():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Rotate production secrets")]
    steps = [_step("Rotate production secrets", step_id="sB")]
    evidence = _evidence(job_id="j1", step_id="s-step-MISSING")

    proposal = strategy.propose(evidence, jobs, steps)
    assert proposal is not None and proposal.step_id is None


def test_step_only_explicit_link_is_honored_within_the_routed_job():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Rotate production secrets")]
    steps = [
        _step("Unrelated zebra gardening", step_id="sA"),
        _step("Rotate production secrets", step_id="sB"),
    ]
    evidence = _evidence(step_id="sA")

    proposal = strategy.propose(evidence, jobs, steps)
    assert proposal is not None
    assert (proposal.job_id, proposal.step_id) == ("j1", "sA")


def test_step_only_explicit_link_from_another_job_is_not_substituted():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Rotate production secrets")]
    steps = [
        _step("Other job step", step_id="sX", job_id="other-job"),
        _step("Rotate production secrets", step_id="sB"),
    ]
    evidence = _evidence(step_id="sX")

    proposal = strategy.propose(evidence, jobs, steps)
    assert proposal is not None
    assert (proposal.job_id, proposal.step_id) == ("j1", None)


def test_routes_to_job_by_term_overlap():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Secret rotation", "How teams rotate production credentials")]
    steps = [_step("Confirm readiness")]
    evidence = _evidence(
        content="It takes too long to rotate production secrets before the next deploy."
    )
    proposal = strategy.propose(evidence, jobs, steps)
    assert proposal is not None
    assert proposal.job_id == "j1"
    assert proposal.statement is not None
    assert "Minimize" in proposal.statement


def test_routes_to_step_within_job():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Secret rotation")]
    steps = [_step("Confirm readiness", stage=JobStage.CONFIRM)]
    evidence = _evidence(content="The rotation of the secret is too slow before the next deploy.")
    proposal = strategy.propose(evidence, jobs, steps)
    assert proposal is not None
    assert proposal.job_id == "j1"


def test_unmatched_record_returns_none():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Customer onboarding", "Welcome new users")]
    evidence = _evidence(content="The database connection pool is exhausted under load.")
    proposal = strategy.propose(evidence, jobs, [])
    assert proposal is None


def test_no_complaint_pattern_returns_none():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Secret rotation")]
    evidence = _evidence(content="Everything works fine and is easy to use.")
    proposal = strategy.propose(evidence, jobs, [])
    assert proposal is None


def test_a_complaint_with_no_measurable_object_yields_no_proposal():
    """A complaint we cannot turn into an ODI object of control is dropped, not guessed.

    The proposal engine must never fabricate an outcome statement out of a
    complaint it cannot parse into the four-part format.
    """
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Data entry")]
    evidence = _evidence(content="It is hard when things happen.")

    proposal = strategy.propose(evidence, jobs, [])

    assert proposal is None


def test_importance_satisfaction_are_suggestions():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Secret rotation")]
    evidence = _evidence(
        content="It takes too long to rotate production secrets before the next deploy. "
        "We cannot do it without a workaround and multiple people are stuck."
    )
    proposal = strategy.propose(evidence, jobs, [])
    assert proposal is not None
    assert proposal.importance is not None
    assert proposal.satisfaction is not None
    assert 1.0 <= proposal.importance <= 10.0
    assert 1.0 <= proposal.satisfaction <= 10.0
    assert 0.0 <= proposal.confidence <= 1.0
    assert proposal.rationale
    assert proposal.quote


def test_heuristic_is_deterministic():
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Secret rotation")]
    steps = [_step("Confirm readiness")]
    evidence = _evidence(content="The rotation of the secret is too slow before the next deploy.")
    p1 = strategy.propose(evidence, jobs, steps)
    p2 = strategy.propose(evidence, jobs, steps)
    assert p1 is not None and p2 is not None
    assert p1.statement == p2.statement
    assert p1.importance == p2.importance
    assert p1.satisfaction == p2.satisfaction


def test_proposal_strategy_protocol_is_satisfied():
    """HeuristicProposalStrategy satisfies the ProposalStrategy protocol."""
    strategy: HeuristicProposalStrategy = HeuristicProposalStrategy()
    assert callable(strategy.propose)


# --- Routing: which job and step a record lands on -------------------------


def test_no_candidate_jobs_leave_a_proposal_jobless_not_dropped():
    """A mappable complaint with no candidate jobs is a jobless proposal, not a drop."""
    strategy = HeuristicProposalStrategy()

    proposal = strategy.propose(_evidence(), [], [])

    assert proposal is not None
    assert (proposal.job_id, proposal.step_id) == (None, None)


def test_evidence_without_usable_terms_cannot_route_to_a_job():
    """When neither side yields a 3+ letter term, overlap is zero, not a lucky match."""
    strategy = HeuristicProposalStrategy()
    jobs = [_job("Secret rotation")]

    assert strategy._route_to_job(_evidence(name="ab", content="cd ef"), jobs) == (None, None)


def test_candidate_jobs_without_usable_terms_are_skipped_not_matched():
    strategy = HeuristicProposalStrategy()

    assert strategy._route_to_job(_evidence(), [_job("a b c")]) == (None, None)


def test_job_route_threshold_is_inclusive_at_the_boundary():
    """A score exactly at the threshold routes; the comparison is ``>=``."""
    evidence = _evidence(content="rotate production secrets before deploy")
    jobs = [_job("production secrets")]  # overlap 2 / union 6 == 1/3

    at_bar = HeuristicProposalStrategy(job_route_threshold=1 / 3)._route_to_job(evidence, jobs)
    just_above = HeuristicProposalStrategy(job_route_threshold=1 / 3 + 1e-9)._route_to_job(
        evidence, jobs
    )

    assert at_bar[0] == "j1"
    assert just_above == (None, None)


def test_equal_overlap_ties_route_to_the_first_candidate():
    """Routing is deterministic: the first candidate wins a tie, never later ones."""
    strategy = HeuristicProposalStrategy()
    evidence = _evidence(content="rotate production secrets before deploy")
    jobs = [_job("production secrets", job_id="j1"), _job("production secrets", job_id="j2")]

    assert strategy._route_to_job(evidence, jobs)[0] == "j1"


def test_step_routing_needs_a_routed_job_and_candidate_steps():
    strategy = HeuristicProposalStrategy()
    job = _job("Secret rotation")
    step = _step("Rotate production secrets")

    assert strategy._route_to_step(_evidence(), [step], None) is None
    assert strategy._route_to_step(_evidence(), [], job) is None


def test_step_routing_ignores_steps_that_belong_to_another_job():
    strategy = HeuristicProposalStrategy()
    job = _job("Secret rotation", job_id="j1")
    foreign = _step("Rotate production secrets", step_id="sX", job_id="other-job")

    assert strategy._route_to_step(_evidence(), [foreign], job) is None


def test_step_routing_requires_usable_evidence_terms():
    strategy = HeuristicProposalStrategy()
    job = _job("Secret rotation", job_id="j1")
    step = _step("Rotate production secrets")

    assert strategy._route_to_step(_evidence(name="ab", content="cd ef"), [step], job) is None


def test_step_routing_picks_the_highest_overlap_step_and_skips_termless_names():
    strategy = HeuristicProposalStrategy()
    job = _job("production secrets", job_id="j1")
    evidence = _evidence(content="rotate production secrets before deploy")
    steps = [
        _step("a b c", step_id="s-empty"),  # no usable terms: skipped, not scored
        _step("unrelated zebra", step_id="s-weak"),
        _step("rotate production secrets", step_id="s-match"),
    ]

    assert strategy._route_to_step(evidence, steps, job) == "s-match"


# --- Extraction: the four ODI parts ---------------------------------------


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("it takes 12 minutes", "minutes"),  # a named unit wins over the digits
        ("the tool is too slow", "time"),  # a time-implying word maps to "time"
        ("we retried 7 times", "number"),  # digits but no named unit fall back to "number"
        ("everything is fine", None),
    ],
)
def test_unit_of_measure_inference(text: str, expected: str | None):
    assert HeuristicProposalStrategy._find_unit_of_measure(text) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("we want to increase throughput", Direction.MAXIMIZE),
        ("boost the signal", Direction.MAXIMIZE),
        ("it is too slow", Direction.MINIMIZE),
        ("reduce wasted time", Direction.MINIMIZE),
    ],
)
def test_direction_inference(text: str, expected: Direction):
    assert HeuristicProposalStrategy._infer_direction(text) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("rotate secrets before the next deploy", "before the next deploy"),
        ("rotate secrets when", "when"),  # a marker at the end still counts as context
        ("rotate secrets now", None),
    ],
)
def test_context_extraction(text: str, expected: str | None):
    assert HeuristicProposalStrategy._find_context(text) == expected


def test_compose_statement_requires_an_object_of_control():
    assert (
        HeuristicProposalStrategy._compose_statement(Direction.MINIMIZE, "time", None, None) is None
    )


def test_compose_statement_omits_a_missing_unit_and_ends_with_a_period():
    statement = HeuristicProposalStrategy._compose_statement(
        Direction.MINIMIZE, None, "production secrets", None
    )

    assert statement == "Minimize to production secrets."


def test_compose_statement_includes_every_supplied_part():
    statement = HeuristicProposalStrategy._compose_statement(
        Direction.MAXIMIZE, "uptime", "deploy", "during a release"
    )

    assert statement == "Maximize the uptime to deploy during a release."


# --- Scoring signals ------------------------------------------------------


def test_severity_raises_importance_and_lowers_satisfaction():
    strategy = HeuristicProposalStrategy()
    quiet = _evidence(content="Everything is fine.")
    severe = _evidence(content="It is stuck and broken; it cannot rotate secrets manually.")

    quiet_importance, quiet_satisfaction, quiet_confidence = strategy._score_signals(quiet)
    severe_importance, severe_satisfaction, severe_confidence = strategy._score_signals(severe)

    assert severe_importance > quiet_importance
    assert severe_satisfaction < quiet_satisfaction
    assert severe_confidence > quiet_confidence


def test_more_speakers_raise_importance_and_confidence():
    strategy = HeuristicProposalStrategy()
    one = _evidence(content="It is slow to rotate secrets. Alice Smith reported it.")
    two = _evidence(content="It is slow to rotate secrets. Alice Smith and Bob Jones reported it.")

    one_importance, _, one_confidence = strategy._score_signals(one)
    two_importance, _, two_confidence = strategy._score_signals(two)

    assert two_importance > one_importance
    assert two_confidence > one_confidence


@pytest.mark.parametrize(
    "content",
    [
        "Everything is fine.",
        "It is stuck and broken; it cannot rotate secrets manually, retry again.",
        "Alice Smith and Bob Jones and Carol Danvers all hit error after error.",
    ],
)
def test_scores_stay_within_their_public_bounds(content: str):
    importance, satisfaction, confidence = HeuristicProposalStrategy._score_signals(
        _evidence(content=content)
    )

    assert importance is not None
    assert satisfaction is not None
    assert 1.0 <= importance <= 10.0
    assert 1.0 <= satisfaction <= 10.0
    assert 0.1 <= confidence <= 0.95
