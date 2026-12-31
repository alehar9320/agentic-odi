"""The latest-briefing route: 204 before any run, the record after one."""

from __future__ import annotations

from datetime import datetime

from agentic_odi_core import BriefingItem, InMemoryRepository, ODIService, RecordChange, RunResult
from agentic_odi_core.sqlite_repository import SQLiteRepository
from agentic_odi_studio_api.app import create_app
from fastapi.testclient import TestClient

_RUN_AT = datetime.fromisoformat("2026-11-04T02:00:00+00:00")


def _client(repo: InMemoryRepository | SQLiteRepository | None = None) -> TestClient:
    return TestClient(create_app(repo or InMemoryRepository()))


def test_an_empty_store_answers_204_not_an_invented_briefing() -> None:
    response = _client().get("/api/briefings/latest")

    assert response.status_code == 204
    assert response.content == b""


def test_a_stored_briefing_comes_back_with_every_item_pointing_at_a_record() -> None:
    repo = InMemoryRepository()
    ODIService(repo).complete_run(
        RunResult(
            run_id="run-1",
            created_at=_RUN_AT,
            changes=(
                RecordChange(
                    kind="added",
                    record_id="EV-1",
                    record_kind="evidence",
                    subject="two new quotes mention onboarding",
                ),
            ),
            failure=BriefingItem(
                kind="failed",
                text="One schedule failed",
                record_id="work-3",
                record_kind="scheduled_work",
            ),
        )
    )

    response = _client(repo).get("/api/briefings/latest")

    assert response.status_code == 200
    body = response.json()
    assert body["run_id"] == "run-1"
    assert body["created_at"] == "2026-11-04T02:00:00+00:00"
    assert [item["kind"] for item in body["items"]] == ["added", "failed"]
    assert [item["record_id"] for item in body["items"]] == ["EV-1", "work-3"]
    assert [item["record_kind"] for item in body["items"]] == ["evidence", "scheduled_work"]


def test_an_empty_night_is_a_stored_briefing_with_no_items() -> None:
    repo = InMemoryRepository()
    ODIService(repo).complete_run(RunResult(run_id="run-1", created_at=_RUN_AT))

    response = _client(repo).get("/api/briefings/latest")

    # A run that found nothing is a record with zero items, not a 204: the
    # client can say "nothing changed overnight" because a run really finished.
    assert response.status_code == 200
    assert response.json()["items"] == []


def test_the_route_serves_a_briefing_rebuilt_from_the_store(tmp_path) -> None:
    db_path = str(tmp_path / "odi.db")
    ODIService(SQLiteRepository(db_path)).complete_run(
        RunResult(
            run_id="run-1",
            created_at=_RUN_AT,
            changes=(
                RecordChange(
                    kind="changed",
                    record_id="O-12",
                    record_kind="outcome",
                    subject="rose to 14.2",
                ),
            ),
        )
    )

    # Reading through a reopened store exercises the event replay, so an item
    # the route cannot serialise would surface here rather than in production.
    response = _client(SQLiteRepository(db_path)).get("/api/briefings/latest")

    assert response.status_code == 200
    body = response.json()
    assert body["created_at"] == "2026-11-04T02:00:00+00:00"
    assert [item["record_id"] for item in body["items"]] == ["O-12"]
