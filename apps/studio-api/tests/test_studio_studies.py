"""Studies through the sidecar: the same records under both backends.

`GET /api/studies` is empty until a study has been opened — the route never
invents a pass over the job. It mirrors the segments surface: a read-only
collection scoped by job, served from the local service or forwarded to the
contract's ``list_studies`` tool when the app runs against MCP.
"""

from __future__ import annotations

import json

from agentic_odi_core import InMemoryRepository
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio import router as router_module
from fastapi.testclient import TestClient


def _client(backend: str = "local") -> TestClient:
    return TestClient(create_app(InMemoryRepository(), backend=backend))


def _service(client: TestClient):
    return client.app.state.service  # type: ignore[attr-defined]


def _seed_job_with_study(client: TestClient) -> str:
    service = _service(client)
    job = service.add_job("Rotate a leaked secret")
    service.open_study(job.id, "Q3 sweep", wave=1)
    return job.id


def test_local_studies_are_empty_until_one_is_opened() -> None:
    client = _client()
    service = _service(client)
    job = service.add_job("Rotate a leaked secret")

    assert client.get("/api/studies").json() == []
    assert client.get(f"/api/studies?job_id={job.id}").json() == []

    study = service.open_study(job.id, "Q3 sweep", wave=1)

    studies = client.get("/api/studies").json()
    assert len(studies) == 1
    assert studies[0]["id"] == study.id
    assert studies[0]["status"] == "planned"
    assert studies[0]["wave"] == 1


def test_local_studies_filter_by_job() -> None:
    client = _client()
    job_id = _seed_job_with_study(client)

    assert len(client.get(f"/api/studies?job_id={job_id}").json()) == 1
    assert client.get("/api/studies?job_id=nope").json() == []


def test_mcp_backend_forwards_to_list_studies(monkeypatch) -> None:
    calls: list[tuple[str, dict]] = []

    async def _call(mcp_url: str, tool: str, arguments: dict) -> str:
        calls.append((tool, arguments))
        return json.dumps([{"id": "st-1", "status": "planned", "wave": 1}])

    monkeypatch.setattr(router_module, "call_mcp_tool", _call)
    client = _client(backend="mcp")

    assert client.get("/api/studies?job_id=j-1&mcp_url=http://mcp").json() == [
        {"id": "st-1", "status": "planned", "wave": 1}
    ]
    assert calls == [("list_studies", {"job_id": "j-1"})]


def test_mcp_backend_requires_mcp_url_with_the_existing_400_shape() -> None:
    client = _client(backend="mcp")
    assert client.get("/api/studies").status_code == 400


def test_local_study_usage_is_empty_until_a_run_is_recorded() -> None:
    client = _client()
    job_id = _seed_job_with_study(client)
    study = _service(client).list_studies(job_id)[0]

    report = client.get(f"/api/studies/{study.id}/usage").json()

    assert report["records"] == []
    assert report["totals"] == {
        "runs": 0,
        "input_tokens": None,
        "output_tokens": None,
        "complete": False,
    }


def test_local_study_usage_returns_records_and_totals() -> None:
    client = _client()
    job_id = _seed_job_with_study(client)
    study = _service(client).list_studies(job_id)[0]
    _service(client).record_study_usage(
        study.id,
        model="gpt-test",
        provider="api.example",
        input_tokens=100,
        output_tokens=40,
        duration_ms=1200,
        turn_id="turn-1",
    )

    report = client.get(f"/api/studies/{study.id}/usage").json()

    assert len(report["records"]) == 1
    assert report["records"][0]["model"] == "gpt-test"
    assert report["totals"] == {
        "runs": 1,
        "input_tokens": 100,
        "output_tokens": 40,
        "complete": True,
    }


def test_study_usage_for_a_missing_study_is_404() -> None:
    client = _client()

    assert client.get("/api/studies/STUDY-MISSING/usage").status_code == 404


def test_mcp_backend_forwards_to_list_study_usage(monkeypatch) -> None:
    calls: list[tuple[str, dict]] = []

    async def _call(mcp_url: str, tool: str, arguments: dict) -> str:
        calls.append((tool, arguments))
        return json.dumps(
            {
                "records": [
                    {
                        "id": "u-1",
                        "study_id": "st-1",
                        "model": "gpt-test",
                        "provider": "api.example",
                        "input_tokens": 100,
                        "output_tokens": 40,
                        "duration_ms": 1200,
                        "turn_id": "turn-1",
                        "created_at": "2026-11-05T10:00:00Z",
                    }
                ],
                "totals": {
                    "runs": 1,
                    "input_tokens": 100,
                    "output_tokens": 40,
                    "complete": True,
                },
            }
        )

    monkeypatch.setattr(router_module, "call_mcp_tool", _call)
    client = _client(backend="mcp")

    report = client.get("/api/studies/st-1/usage?mcp_url=http://mcp").json()

    assert calls == [("list_study_usage", {"study_id": "st-1"})]
    assert report["records"][0]["model"] == "gpt-test"
    assert report["totals"]["runs"] == 1


def test_mcp_backend_maps_a_missing_study_to_404(monkeypatch) -> None:
    async def _call(mcp_url: str, tool: str, arguments: dict) -> str:
        return json.dumps(
            {
                "error": {"code": "not_found", "message": "Study not found: st-1"},
                "message": "Study not found: st-1",
            }
        )

    monkeypatch.setattr(router_module, "call_mcp_tool", _call)
    client = _client(backend="mcp")

    response = client.get("/api/studies/st-1/usage?mcp_url=http://mcp")

    assert response.status_code == 404, response.text
    assert response.json()["error"]["message"] == "Study not found: st-1"
