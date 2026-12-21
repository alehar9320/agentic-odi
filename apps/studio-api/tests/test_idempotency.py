"""The sidecar replays a repeated Idempotency-Key instead of writing twice."""

from __future__ import annotations

from agentic_odi_studio_api.studio.idempotency import IdempotencyMiddleware
from fastapi import FastAPI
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
