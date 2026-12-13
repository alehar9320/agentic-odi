"""Cross-artifact search over the ODI store (#538, epic #325).

One query finds a remembered phrase wherever it was recorded — a job, a step,
an outcome, an evidence quote, an observation, a segment, or a strategy —
grouped per artifact, capped per group, and bounded by a scan cap. Matching
is case-insensitive substring over the record's own words and id only:
evidence ``raw`` payloads are never searched and never returned.
"""

from __future__ import annotations

import pytest
from agentic_odi_core.errors import ValidationError
from agentic_odi_core.models import Observation, Segment, Strategy, StrategyKind
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.services import (
    SEARCH_PER_GROUP_LIMIT,
    SEARCH_SCAN_LIMIT,
    ODIService,
    manual_claim_check,
)

NEEDLE = "secret"


@pytest.fixture
def repo() -> InMemoryRepository:
    return InMemoryRepository()


@pytest.fixture
def service(repo: InMemoryRepository) -> ODIService:
    return ODIService(repo)


def _seeded(service: ODIService, repo: InMemoryRepository) -> dict[str, str]:
    """One matching record per kind for the query ``secret`` (plus segment/strategy)."""
    job = service.add_job(
        "Rotate a leaked secret", description="Recover access when a credential leaks"
    )
    step = service.add_step(job.id, "Gather the current secrets", order=1, allow_empty_job_map=True)
    outcome = service.add_outcome(
        job.id,
        "Minimize the time it takes to rotate a secret when it leaks",
        importance=9.0,
        satisfaction=2.0,
        step_id=step.id,
        claim_check=manual_claim_check(),
    )
    evidence = service.add_evidence(
        source_name="Gong",
        source_kind="mcp",
        name="Acme rotation call",
        content="A junior engineer broke staging because the secret was not copied.",
        raw={"secret_note": "needle-in-raw-only"},
        outcome_id=outcome.id,
        step_id=step.id,
    )
    observation = repo.add_observation(Observation(text="Secrets rotation took an afternoon"))
    segment = repo.add_segment(
        Segment(
            name="Cap platform team",
            people="Platform engineers who rotate secret credentials",
            job_statement="Rotate a leaked secret",
            rationale="Their outcomes cluster on rotation time.",
            confidence=0.9,
        )
    )
    strategy = repo.add_strategy(
        Strategy(
            kind=StrategyKind.DIFFERENTIATED,
            thesis="Differentiate on the secret rotation experience.",
        )
    )
    return {
        "job": job.id,
        "step": step.id,
        "outcome": outcome.id,
        "evidence": evidence.id,
        "observation": observation.id,
        "segment": segment.id,
        "strategy": strategy.id,
    }


def _groups_by_kind(result: dict) -> dict[str, dict]:
    return {group["kind"]: group for group in result["groups"]}


def test_search_groups_hits_by_artifact(service: ODIService, repo: InMemoryRepository) -> None:
    ids = _seeded(service, repo)

    result = service.search(NEEDLE)

    assert result["query"] == NEEDLE
    assert result["truncated"] is False
    groups = _groups_by_kind(result)
    assert set(groups) == {
        "outcome",
        "evidence",
        "observation",
        "job",
        "step",
        "segment",
        "strategy",
    }
    assert result["total"] == 7
    for kind, record_id in ids.items():
        (hit,) = groups[kind]["hits"]
        assert hit["id"] == record_id
        assert hit["kind"] == kind
        assert hit["label"]
        assert hit["snippet"]
        assert set(hit) == {"kind", "id", "label", "snippet", "score"}


def test_search_strips_the_query(service: ODIService, repo: InMemoryRepository) -> None:
    _seeded(service, repo)

    assert service.search(f"  {NEEDLE}  ")["query"] == NEEDLE


def test_search_is_case_insensitive(service: ODIService, repo: InMemoryRepository) -> None:
    _seeded(service, repo)

    lower = service.search(NEEDLE)
    upper = service.search(NEEDLE.upper())

    assert [g["kind"] for g in upper["groups"]] == [g["kind"] for g in lower["groups"]]
    assert upper["total"] == lower["total"] == 7


@pytest.mark.parametrize("query", ["", "   "])
def test_search_refuses_an_empty_query(
    service: ODIService, repo: InMemoryRepository, query: str
) -> None:
    _seeded(service, repo)

    with pytest.raises(ValidationError, match="empty"):
        service.search(query)


@pytest.mark.parametrize("limits", [{"per_group_limit": 0}, {"scan_limit": 0}])
def test_search_refuses_nonpositive_limits(service: ODIService, limits: dict[str, int]) -> None:
    with pytest.raises(ValidationError, match="positive"):
        service.search(NEEDLE, **limits)


def test_search_with_no_match_returns_no_groups(service: ODIService) -> None:
    service.add_job("Rotate a leaked secret")

    result = service.search("nonexistent-phrase")

    assert result == {
        "query": "nonexistent-phrase",
        "groups": [],
        "total": 0,
        "truncated": False,
    }


def test_search_never_matches_evidence_raw(service: ODIService, repo: InMemoryRepository) -> None:
    _seeded(service, repo)

    result = service.search("needle-in-raw-only")

    assert result["total"] == 0
    assert result["groups"] == []


def test_search_exact_id_scores_higher_than_a_label_match(
    service: ODIService, repo: InMemoryRepository
) -> None:
    ids = _seeded(service, repo)

    by_id = service.search(ids["outcome"])
    (outcome_hit,) = _groups_by_kind(by_id)["outcome"]["hits"]
    assert outcome_hit["score"] == 100

    by_label = service.search("rotate a leaked secret")
    groups = _groups_by_kind(by_label)
    (job_hit,) = groups["job"]["hits"]
    assert job_hit["score"] == 100  # the job's name is exactly the query


def test_search_label_match_outranks_body_match(
    service: ODIService, repo: InMemoryRepository
) -> None:
    _seeded(service, repo)

    result = service.search("staging")  # only in the evidence content

    (evidence_hit,) = _groups_by_kind(result)["evidence"]["hits"]
    assert evidence_hit["score"] == 25


def test_search_id_only_match_scores_lowest(service: ODIService, repo: InMemoryRepository) -> None:
    ids = _seeded(service, repo)
    fragment = ids["outcome"][:8]
    assert fragment not in "Minimize the time it takes to rotate a secret when it leaks"

    result = service.search(fragment)

    (outcome_hit,) = _groups_by_kind(result)["outcome"]["hits"]
    assert outcome_hit["score"] == 10


def test_search_orders_hits_best_score_first(service: ODIService) -> None:
    service.add_job("Rotate a secret")
    service.add_job("Rotate a secret quickly")

    result = service.search("rotate a secret")

    labels = [hit["label"] for hit in _groups_by_kind(result)["job"]["hits"]]
    scores = [hit["score"] for hit in _groups_by_kind(result)["job"]["hits"]]
    assert labels == ["Rotate a secret", "Rotate a secret quickly"]
    assert scores == sorted(scores, reverse=True)


def test_search_snippet_is_bounded_around_the_match(service: ODIService) -> None:
    job = service.add_job("Long evidence job")
    service.add_evidence(
        source_name="Gong",
        source_kind="mcp",
        name="Long evidence",
        content=("word " * 100) + "needlephrase" + (" word" * 100),
    )
    assert job.id

    result = service.search("needlephrase")

    (hit,) = _groups_by_kind(result)["evidence"]["hits"]
    assert "needlephrase" in hit["snippet"]
    assert len(hit["snippet"]) <= 162
    assert hit["snippet"].startswith("…")


def test_search_snippet_falls_back_to_the_head_when_only_the_source_matches(
    service: ODIService,
) -> None:
    # The needle lands only in the evidence ``source_name`` (an extra), so it
    # never appears in the ``label — body`` text the snippet is cut from; a
    # long text then falls back to its bounded head instead of a window.
    service.add_evidence(
        source_name="needlephrase archive",
        source_kind="mcp",
        name="Long evidence " + "word " * 60,
        content="filler " * 60,
    )

    result = service.search("needlephrase")

    (hit,) = _groups_by_kind(result)["evidence"]["hits"]
    assert hit["score"] == 25
    assert hit["snippet"].startswith("Long evidence")
    assert len(hit["snippet"]) == 161
    assert hit["snippet"].endswith("…")


def test_search_caps_each_group_and_reports_truncation(service: ODIService) -> None:
    for index in range(25):
        service.add_job(f"Capneedle job {index:02d}")

    result = service.search("capneedle")

    (job_group,) = result["groups"]
    assert job_group["kind"] == "job"
    assert len(job_group["hits"]) == SEARCH_PER_GROUP_LIMIT == 20
    assert result["total"] == 25
    assert result["truncated"] is True


def test_search_scan_cap_stops_the_scan(service: ODIService) -> None:
    job = service.add_job("Capneedle holder")
    for index in range(8):
        service.add_outcome(
            job.id,
            f"Minimize the time it takes to resolve capneedle case {index} when it recurs",
            claim_check=manual_claim_check(),
        )

    result = service.search("capneedle", scan_limit=5)

    (outcome_group,) = result["groups"]
    assert outcome_group["kind"] == "outcome"
    assert len(outcome_group["hits"]) == 5
    assert result["total"] == 5
    assert result["truncated"] is True


def test_search_default_bounds_are_documented_constants() -> None:
    assert SEARCH_PER_GROUP_LIMIT == 20
    assert SEARCH_SCAN_LIMIT == 1000
