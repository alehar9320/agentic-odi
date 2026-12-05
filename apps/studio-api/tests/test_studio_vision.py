"""Vision and the bets saved against it survive the browser (#312).

The panel is not here yet; this pins the store and the routes it will read:
one vision per sidecar, a thesis that carries the score recomputed from the live
outcome, and a second post of the same thesis adding nothing.
"""

from __future__ import annotations

from agentic_odi_core import InMemoryRepository
from agentic_odi_studio_api.app import create_app
from fastapi.testclient import TestClient


def _client(backend: str = "local") -> TestClient:
    return TestClient(create_app(InMemoryRepository(), backend=backend))


def _scored_outcome(
    client: TestClient, *, importance: float = 8.0, satisfaction: float = 3.0
) -> dict:
    job_id = client.post("/api/jobs", json={"name": "Ship a service"}).json()["id"]
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job_id,
            "statement": "Minimize the time it takes to ship when a release is cut",
            "importance": importance,
            "satisfaction": satisfaction,
        },
    ).json()
    return outcome


def test_a_store_with_no_vision_answers_null() -> None:
    client = _client()

    response = client.get("/api/vision")

    assert response.status_code == 200
    assert response.json() == {"ok": True, "result": None}


def test_the_vision_round_trips_through_the_sidecar() -> None:
    client = _client()
    written = {
        "vision": "Every release ships the same day it is cut.",
        "values": ["Honesty about what broke"],
        "methods": ["Cut smaller releases"],
        "obstacles": ["Manual sign-off"],
        "measures": ["Lead time under a day"],
    }

    saved = client.put("/api/vision", json=written)
    read_back = client.get("/api/vision")

    assert saved.status_code == 200
    assert saved.json()["result"] == written
    assert read_back.json()["result"] == written


def test_a_vision_survives_a_new_client_on_the_same_store() -> None:
    repository = InMemoryRepository()
    first = TestClient(create_app(repository, backend="local"))
    first.put("/api/vision", json={"vision": "Bets we can falsify", "values": []})

    second = TestClient(create_app(repository, backend="local"))

    assert second.get("/api/vision").json()["result"]["vision"] == "Bets we can falsify"


def test_a_thesis_stores_the_score_recomputed_from_the_outcome() -> None:
    client = _client()
    outcome = _scored_outcome(client, importance=8.0, satisfaction=3.0)

    response = client.post(
        "/api/theses",
        json={
            "outcome_id": outcome["id"],
            "statement": "Ship same-day by cutting smaller releases",
            "rationale": "The release train is the obstacle.",
            # Scores in the body are ignored: 8 + max(8 - 3, 0) = 13 is what the
            # outcome supports, not the 1.0 the browser claims.
            "importance": 1.0,
            "satisfaction": 1.0,
        },
    )

    assert response.status_code == 200, response.text
    thesis = response.json()["result"]
    assert thesis["outcome_id"] == outcome["id"]
    assert thesis["job_id"] == outcome["job_id"]
    assert thesis["importance"] == 8.0
    assert thesis["satisfaction"] == 3.0
    assert thesis["opportunity_score"] == 13.0


def test_a_thesis_whose_outcome_is_gone_is_refused() -> None:
    client = _client()

    response = client.post(
        "/api/theses",
        json={"outcome_id": "no-such-outcome", "statement": "Ship same-day"},
    )

    assert response.status_code == 404
    assert client.get("/api/theses").json()["result"] == []


def test_an_unscored_outcome_gets_no_bet_and_no_invented_score() -> None:
    client = _client()
    job_id = client.post("/api/jobs", json={"name": "Ship a service"}).json()["id"]
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "",
            "job_id": job_id,
            "statement": "Minimize the time it takes to ship when a release is cut",
        },
    ).json()

    response = client.post(
        "/api/theses",
        json={"outcome_id": outcome["id"], "statement": "Ship same-day"},
    )

    assert response.status_code == 422
    assert "Score the outcome" in response.json()["error"]["message"]
    assert client.get("/api/theses").json()["result"] == []


def test_reposting_a_migrated_thesis_keeps_the_one_row() -> None:
    client = _client()
    outcome = _scored_outcome(client)
    body = {
        "outcome_id": outcome["id"],
        "statement": "Ship same-day by cutting smaller releases",
        "created_at": "2026-10-30T09:00:00+00:00",
    }

    first = client.post("/api/theses", json=body)
    second = client.post("/api/theses", json=body)

    assert first.status_code == second.status_code == 200
    assert first.json()["result"]["id"] == second.json()["result"]["id"]
    theses = client.get("/api/theses").json()["result"]
    assert [thesis["created_at"] for thesis in theses] == ["2026-10-30T09:00:00+00:00"]


def test_a_removed_thesis_leaves_the_list_and_a_second_remove_is_not_found() -> None:
    client = _client()
    outcome = _scored_outcome(client)
    thesis = client.post(
        "/api/theses",
        json={"outcome_id": outcome["id"], "statement": "Ship same-day"},
    ).json()["result"]

    removed = client.delete(f"/api/theses/{thesis['id']}")
    again = client.delete(f"/api/theses/{thesis['id']}")

    assert removed.status_code == 200
    assert client.get("/api/theses").json()["result"] == []
    assert again.status_code == 404


def test_the_mcp_backend_reads_read_only_and_refuses_writes_with_a_reason() -> None:
    client = _client(backend="mcp")

    assert client.get("/api/vision").json()["result"] is None
    assert client.get("/api/theses").json()["result"] == []

    writes = [
        client.put("/api/vision", json={"vision": "Anything"}),
        client.post("/api/theses", json={"outcome_id": "x", "statement": "y"}),
        client.delete("/api/theses/abc"),
    ]

    for response in writes:
        assert response.status_code == 422
        assert "local Studio sidecar" in response.json()["error"]["message"]
    assert client.get("/api/theses").json()["result"] == []


def test_the_vision_text_is_bounded_like_every_other_stored_text() -> None:
    client = _client()

    response = client.put("/api/vision", json={"vision": "x" * 2_001})

    assert response.status_code == 422
    assert client.get("/api/vision").json()["result"] is None
