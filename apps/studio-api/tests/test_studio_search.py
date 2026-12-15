"""``GET /api/search``: grouped, bounded search over every stored artifact (#538).

The route is owned by ``ODIService.search``; these tests pin the HTTP shape
(the ``SearchResponse`` the Studio search box consumes), the 400 for an empty
query, and that the route answers only GET.
"""

from __future__ import annotations

import pytest
from agentic_odi_core import InMemoryRepository, manual_claim_check
from agentic_odi_studio_api.app import create_app
from fastapi.testclient import TestClient


def _seeded_client() -> TestClient:
    repo = InMemoryRepository()
    client = TestClient(create_app(repo, backend="local"))
    service = client.app.state.service  # type: ignore[attr-defined]

    job = service.add_job("Rotate a leaked secret")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time it takes to rotate a secret when it leaks",
        importance=9.0,
        satisfaction=2.0,
        claim_check=manual_claim_check(),
    )
    service.add_evidence(
        source_name="Gong",
        source_kind="mcp",
        name="Acme rotation call",
        content="Because the secret was not copied, staging broke.",
        outcome_id=outcome.id,
    )
    return client


def test_search_route_returns_grouped_hits() -> None:
    client = _seeded_client()

    response = client.get("/api/search", params={"q": "secret"})

    assert response.status_code == 200
    body = response.json()
    assert set(body) == {"query", "groups", "total", "truncated"}
    assert body["query"] == "secret"
    assert body["truncated"] is False
    groups = {group["kind"]: group for group in body["groups"]}
    assert {"outcome", "evidence", "job"} <= set(groups)
    for group in body["groups"]:
        assert set(group) == {"kind", "label", "hits"}
        for hit in group["hits"]:
            assert set(hit) == {"kind", "id", "label", "snippet", "score"}
            assert "secret" in (hit["label"] + hit["snippet"]).lower()


@pytest.mark.parametrize("query", ["", "   "])
def test_search_route_empty_query_is_400(query: str) -> None:
    client = _seeded_client()

    response = client.get("/api/search", params={"q": query})

    assert response.status_code == 400


def test_search_route_missing_query_is_422() -> None:
    client = _seeded_client()

    assert client.get("/api/search").status_code == 422


def test_search_route_no_match_is_an_empty_answer() -> None:
    client = _seeded_client()

    response = client.get("/api/search", params={"q": "nonexistent-phrase"})

    assert response.status_code == 200
    assert response.json() == {
        "query": "nonexistent-phrase",
        "groups": [],
        "total": 0,
        "truncated": False,
    }


def test_search_route_is_get_only() -> None:
    client = _seeded_client()

    assert client.post("/api/search", params={"q": "secret"}).status_code == 405
