"""The sidecar replays a repeated Idempotency-Key instead of writing twice."""

from __future__ import annotations

import asyncio
from pathlib import Path

from agentic_odi_core.sqlite_repository import SQLiteRepository
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio.idempotency import IdempotencyMiddleware
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient


def _app() -> tuple[FastAPI, dict[str, int]]:
    app = FastAPI()
    app.add_middleware(IdempotencyMiddleware)
    calls = {"n": 0}

    @app.post("/api/jobs")
    def create_job() -> dict[str, str]:
        calls["n"] += 1
        return {"id": f"job-{calls['n']}"}

    @app.patch("/api/jobs/{job_id}")
    def update_job(job_id: str) -> dict[str, str]:
        calls["n"] += 1
        return {"id": job_id, "name": f"name-{calls['n']}"}

    @app.get("/api/jobs")
    def list_jobs() -> dict[str, int]:
        calls["n"] += 1
        return {"n": calls["n"]}

    return app, calls


def test_repeated_key_replays_the_first_response() -> None:
    app, calls = _app()
    client = TestClient(app)

    first = client.post("/api/jobs", headers={"Idempotency-Key": "rec-1"})
    second = client.post("/api/jobs", headers={"Idempotency-Key": "rec-1"})

    assert first.status_code == 200
    assert second.status_code == 200
    assert second.json() == first.json()
    assert calls["n"] == 1


def test_distinct_keys_each_reach_the_router() -> None:
    app, calls = _app()
    client = TestClient(app)

    client.post("/api/jobs", headers={"Idempotency-Key": "rec-1"})
    client.post("/api/jobs", headers={"Idempotency-Key": "rec-2"})

    assert calls["n"] == 2


def test_a_request_without_a_key_is_never_replayed() -> None:
    app, calls = _app()
    client = TestClient(app)

    client.post("/api/jobs")
    client.post("/api/jobs")

    assert calls["n"] == 2


def test_patch_and_post_keys_do_not_collide() -> None:
    app, calls = _app()
    client = TestClient(app)

    client.post("/api/jobs", headers={"Idempotency-Key": "same"})
    client.patch("/api/jobs/job-1", headers={"Idempotency-Key": "same"})

    assert calls["n"] == 2


def test_reads_ignore_the_key() -> None:
    app, calls = _app()
    client = TestClient(app)

    client.get("/api/jobs", headers={"Idempotency-Key": "rec-1"})
    client.get("/api/jobs", headers={"Idempotency-Key": "rec-1"})

    assert calls["n"] == 2


def test_client_errors_are_not_cached_so_retries_can_succeed() -> None:
    app = FastAPI()
    app.add_middleware(IdempotencyMiddleware)
    state = {"calls": 0, "conflict": True}

    @app.post("/api/jobs")
    def create_job() -> dict[str, str]:
        state["calls"] += 1
        if state["conflict"]:
            raise HTTPException(status_code=409, detail="conflict")
        return {"id": "job-ok"}

    client = TestClient(app)
    first = client.post("/api/jobs", headers={"Idempotency-Key": "rec-409"})
    assert first.status_code == 409

    state["conflict"] = False
    second = client.post("/api/jobs", headers={"Idempotency-Key": "rec-409"})
    assert second.status_code == 200
    assert second.json() == {"id": "job-ok"}
    assert state["calls"] == 2


def test_concurrent_requests_with_same_key_serialize_and_execute_once() -> None:
    import httpx

    app = FastAPI()
    app.add_middleware(IdempotencyMiddleware)
    state = {"calls": 0}
    entered = asyncio.Event()
    release = asyncio.Event()

    @app.post("/api/jobs")
    async def create_job() -> dict[str, str]:
        state["calls"] += 1
        entered.set()
        await release.wait()
        return {"id": f"job-{state['calls']}"}

    async def _run() -> None:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
            first_task = asyncio.create_task(
                client.post("/api/jobs", headers={"Idempotency-Key": "race-1"})
            )
            await entered.wait()
            second_task = asyncio.create_task(
                client.post("/api/jobs", headers={"Idempotency-Key": "race-1"})
            )
            await asyncio.sleep(0)
            release.set()
            first, second = await asyncio.gather(first_task, second_task)
            assert first.status_code == 200
            assert second.status_code == 200
            assert first.json() == {"id": "job-1"}
            assert second.json() == {"id": "job-1"}
            assert state["calls"] == 1

    asyncio.run(_run())


def test_idempotency_receipt_survives_sidecar_restart(tmp_path: Path) -> None:
    odi_db = tmp_path / "odi.db"

    app1 = create_app(repo=SQLiteRepository(str(odi_db)), backend="local")
    with TestClient(app1) as client1:
        first = client1.post(
            "/api/jobs",
            json={"name": "Survive restart"},
            headers={"Idempotency-Key": "rec-restart"},
        )
        assert first.status_code == 200

    # A brand-new sidecar process (fresh FastAPI app + StudioMemory reopen)
    # replays the stored receipt instead of creating a second job.
    app2 = create_app(repo=SQLiteRepository(str(odi_db)), backend="local")
    with TestClient(app2) as client2:
        second = client2.post(
            "/api/jobs",
            json={"name": "Survive restart"},
            headers={"Idempotency-Key": "rec-restart"},
        )
        assert second.status_code == 200
        assert second.json() == first.json()
        jobs = client2.get("/api/jobs").json()["result"]
        assert len(jobs) == 1
