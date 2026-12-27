"""The four signal routes answer under both the local and the mcp backend."""

from __future__ import annotations

import asyncio
import json

from agentic_odi_core import InMemoryRepository, SignalKind
from agentic_odi_core.remote import StudioError, StudioErrorCode
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio import router as router_module
from agentic_odi_studio_api.studio.errors import StudioHTTPError
from fastapi.testclient import TestClient
from starlette.requests import Request


def _client(backend: str = "local") -> TestClient:
    return TestClient(create_app(InMemoryRepository(), backend=backend))


def _make_signal(client: TestClient) -> dict:
    client.post("/api/jobs", json={"name": "Ship a service", "description": "Platform"})
    listed = client.get("/api/signals")
    assert listed.status_code == 200
    signals = listed.json()
    assert [signal["kind"] for signal in signals] == ["job_added"]
    return signals[0]


def test_local_backend_lists_job_added_as_a_real_signal() -> None:
    client = _client()
    signal = _make_signal(client)
    assert signal["subject_kind"] == "job"
    assert signal["severity"] == "info"
    assert signal["fingerprint"]
    assert signal["created_at"]


def test_local_backend_unread_count_tracks_reads_and_dismissals() -> None:
    client = _client()
    signal = _make_signal(client)
    assert client.get("/api/signals/unread-count").json() == {"count": 1}

    read = client.post(f"/api/signals/{signal['id']}/read", json={})
    assert read.status_code == 200
    assert read.json()["read_at"]
    assert client.get("/api/signals/unread-count").json() == {"count": 0}

    dismissed = client.post(f"/api/signals/{signal['id']}/dismiss", json={})
    assert dismissed.status_code == 200
    assert dismissed.json()["dismissed_at"]
    assert client.get("/api/signals").json() == []


def test_local_backend_returns_404_for_an_unknown_signal_id() -> None:
    client = _client()
    for path in ("/api/signals/nope/read", "/api/signals/nope/dismiss"):
        response = client.post(path, json={})
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "not_found"


def test_local_backend_excludes_budget_suppressed_signals(monkeypatch) -> None:
    monkeypatch.delenv("AGENTIC_ODI_SIGNAL_BUDGET", raising=False)
    client = _client()
    _make_signal(client)
    service = client.app.state.service  # type: ignore[attr-defined]
    for index in range(25):
        service.record_signal(
            SignalKind.JOB_ADDED,
            f"extra job {index}",
            subject_kind="job",
            subject_id=f"j-{index}",
            discriminator=f"j-{index}",
        )
    feed = client.get("/api/signals").json()
    assert len(feed) == 20
    assert client.get("/api/signals/unread-count").json() == {"count": 20}


def test_local_backend_reads_one_subject_history(monkeypatch) -> None:
    monkeypatch.delenv("AGENTIC_ODI_SIGNAL_BUDGET", raising=False)
    client = _client()
    service = client.app.state.service  # type: ignore[attr-defined]
    wanted = service.record_signal(
        SignalKind.OUTCOME_SCORED,
        "Wanted",
        subject_kind="outcome",
        subject_id="o-1",
        discriminator="o-1",
    )
    service.record_signal(
        SignalKind.OUTCOME_SCORED,
        "Other",
        subject_kind="outcome",
        subject_id="o-2",
        discriminator="o-2",
    )

    filtered = client.get("/api/signals?subject_kind=outcome&subject_ids=o-1")
    assert filtered.status_code == 200
    assert [signal["id"] for signal in filtered.json()] == [wanted.id]

    # Filtering by subject_kind alone omits other subject kinds without requiring subject_ids.
    service.record_signal(
        SignalKind.JOB_ADDED,
        "Job signal",
        subject_kind="job",
        subject_id="j-1",
        discriminator="j-1",
    )
    by_kind = client.get("/api/signals?subject_kind=outcome")
    assert by_kind.status_code == 200
    assert [signal["title"] for signal in by_kind.json()] == ["Other", "Wanted"]

    # The route without a subject still reads the whole feed.
    assert len(client.get("/api/signals").json()) == 3


def test_mcp_backend_passes_subject_kind_without_subject_ids(monkeypatch) -> None:
    calls: list[dict] = []

    async def _call(mcp_url: str, tool: str, arguments: dict) -> str:
        calls.append(arguments)
        return json.dumps([])

    monkeypatch.setattr(router_module, "call_mcp_tool", _call)
    client = _client(backend="mcp")

    listed = client.get("/api/signals?subject_kind=outcome&mcp_url=http://mcp")
    assert listed.status_code == 200
    assert calls == [{"unread_only": False, "limit": 50, "subject_kind": "outcome"}]


def test_mcp_backend_passes_the_subject_filter(monkeypatch) -> None:
    calls: list[dict] = []

    async def _call(mcp_url: str, tool: str, arguments: dict) -> str:
        calls.append(arguments)
        return json.dumps([])

    monkeypatch.setattr(router_module, "call_mcp_tool", _call)
    client = _client(backend="mcp")

    listed = client.get(
        "/api/signals?subject_kind=outcome&subject_ids=o-1&subject_ids=o-2&mcp_url=http://mcp"
    )
    assert listed.status_code == 200
    assert calls == [
        {
            "unread_only": False,
            "limit": 50,
            "subject_kind": "outcome",
            "subject_ids": ["o-1", "o-2"],
        }
    ]


def test_mcp_backend_forwards_an_empty_subject_list_instead_of_dropping_it(monkeypatch) -> None:
    """No subjects asks for nothing; dropping the filter would read the feed."""
    calls: list[dict] = []

    async def _call(mcp_url: str, tool: str, arguments: dict) -> str:
        calls.append(arguments)
        return json.dumps([])

    monkeypatch.setattr(router_module, "call_mcp_tool", _call)
    mcp_client = _client(backend="mcp")
    # A query string cannot spell an empty list, so the route is called the way
    # an in-process caller holding no subjects would call it.
    mcp_rows = asyncio.run(
        router_module.get_signals(
            request=Request(
                {
                    "type": "http",
                    "app": mcp_client.app,
                    "method": "GET",
                    "path": "/api/signals",
                    "query_string": b"",
                    "headers": [],
                }
            ),
            unread_only=False,
            limit=50,
            subject_kind=None,
            subject_ids=[],
            mcp_url="http://mcp",
        )
    )

    assert mcp_rows == []
    # The empty list reaches the MCP tool; dropping it would read the feed.
    assert calls == [{"unread_only": False, "limit": 50, "subject_ids": []}]


def test_mcp_backend_calls_the_contract_tools(monkeypatch) -> None:
    calls: list[tuple[str, str, dict]] = []

    async def _call(mcp_url: str, tool: str, arguments: dict) -> str:
        calls.append((mcp_url, tool, arguments))
        if tool == "list_signals":
            return json.dumps([{"id": "sig-1", "kind": "job_added"}])
        return 'Signal marked as read: {"id": "sig-1", "read_at": "now"}'

    monkeypatch.setattr(router_module, "call_mcp_tool", _call)
    client = _client(backend="mcp")

    listed = client.get("/api/signals?unread_only=true&limit=10&mcp_url=http://mcp")
    assert listed.status_code == 200
    assert listed.json() == [{"id": "sig-1", "kind": "job_added"}]

    read = client.post("/api/signals/sig-1/read", json={"mcp_url": "http://mcp"})
    assert read.status_code == 200
    assert read.json()["read_at"] == "now"

    assert calls[0] == ("http://mcp", "list_signals", {"unread_only": True, "limit": 10})
    assert calls[1] == ("http://mcp", "mark_signal_read", {"signal_id": "sig-1"})


def test_mcp_backend_unread_counts_from_the_list_tool(monkeypatch) -> None:
    async def _call(mcp_url: str, tool: str, arguments: dict) -> str:
        assert tool == "list_signals"
        assert arguments == {"unread_only": True, "limit": 1000}
        return json.dumps([{"id": "a"}, {"id": "b"}])

    monkeypatch.setattr(router_module, "call_mcp_tool", _call)
    client = _client(backend="mcp")
    assert client.get("/api/signals/unread-count?mcp_url=http://mcp").json() == {"count": 2}


def test_mcp_backend_maps_unknown_signal_ids_to_404(monkeypatch) -> None:
    async def _call(mcp_url: str, tool: str, arguments: dict) -> str:
        raise StudioHTTPError(
            StudioError(code=StudioErrorCode.NOT_FOUND, message="signal not found: nope")
        )

    monkeypatch.setattr(router_module, "call_mcp_tool", _call)
    client = _client(backend="mcp")
    response = client.post("/api/signals/nope/dismiss", json={"mcp_url": "http://mcp"})
    assert response.status_code == 404


def test_mcp_backend_requires_mcp_url_with_the_existing_400_shape() -> None:
    client = _client(backend="mcp")
    response = client.post("/api/signals/sig-1/read", json={})
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "validation"
