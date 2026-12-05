"""The latest-briefing route: 204 before any run, the record after one."""

from __future__ import annotations

from agentic_odi_core import InMemoryRepository, ODIService
from agentic_odi_studio_api.app import create_app
from fastapi.testclient import TestClient


def _client(repo: InMemoryRepository | None = None) -> TestClient:
    return TestClient(create_app(repo or InMemoryRepository()))


def test_an_empty_store_answers_204_not_an_invented_briefing() -> None:
    response = _client().get("/api/briefings/latest")

    assert response.status_code == 204
    assert response.content == b""


def test_a_stored_briefing_comes_back_with_every_item_pointing_at_a_record() -> None:
    repo = InMemoryRepository()
    ODIService(repo).complete_run(
        {
            "run_id": "run-1",
            "created_at": "2026-11-04T02:00:00+00:00",
            "changes": [
                {
                    "kind": "added",
                    "text": "Two new quotes mention onboarding",
                    "record_id": "EV-1",
                    "record_kind": "evidence",
                },
                {
                    "kind": "failed",
                    "text": "One schedule failed",
                    "record_id": "work-3",
                    "record_kind": "agent_work",
                },
            ],
        }
    )

    response = _client(repo).get("/api/briefings/latest")

    assert response.status_code == 200
    body = response.json()
    assert body["run_id"] == "run-1"
    assert [item["kind"] for item in body["items"]] == ["added", "failed"]
    assert [item["record_id"] for item in body["items"]] == ["EV-1", "work-3"]
    assert [item["record_kind"] for item in body["items"]] == ["evidence", "agent_work"]


def test_an_empty_night_is_a_stored_briefing_with_no_items() -> None:
    repo = InMemoryRepository()
    ODIService(repo).complete_run({"run_id": "run-1", "created_at": "2026-11-04T02:00:00+00:00"})

    response = _client(repo).get("/api/briefings/latest")

    # A run that found nothing is a record with zero items, not a 204: the
    # client can say "nothing changed overnight" because a run really finished.
    assert response.status_code == 200
    assert response.json()["items"] == []


def test_the_route_never_500s_on_an_item_it_cannot_serve() -> None:
    repo = InMemoryRepository()
    ODIService(repo).complete_run(
        {
            "run_id": "run-1",
            "created_at": "2026-11-04T02:00:00+00:00",
            "changes": [{"kind": "bogus"}],
        }
    )

    response = _client(repo).get("/api/briefings/latest")

    assert response.status_code == 200
    assert response.json()["items"] == []
