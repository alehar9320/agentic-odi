"""Tests for the Living Studio sidecar API (``/api/*``)."""

from __future__ import annotations

import asyncio
import json
import logging
import socket
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agentic_odi_core import InMemoryRepository, ODIService
from agentic_odi_core.errors import StoreCorrupt
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio import changelog as changelog_module
from agentic_odi_studio_api.studio.changelog import get_changelog, parse_changelog_markdown
from agentic_odi_studio_api.studio.router import _with_stored_key
from fastapi.testclient import TestClient

OFFLINE = {
    "base_url": "http://127.0.0.1:1/v1",
    "api_key": "k",
    "model": "m",
    "mcp_url": "http://127.0.0.1:1/mcp",
}


def _client() -> TestClient:
    app = create_app(InMemoryRepository())
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {app.state.studio_token}"})
    return client


def _mcp_client() -> TestClient:
    app = create_app(InMemoryRepository(), backend="mcp")
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {app.state.studio_token}"})
    return client


def _closed_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _closed_url(path: str) -> str:
    return f"http://127.0.0.1:{_closed_port()}{path}"


class _ListeningSocket:
    def __init__(self) -> None:
        self._sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self._sock.bind(("127.0.0.1", 0))
        self._sock.listen(1)
        self.port: int = self._sock.getsockname()[1]

    def url(self, path: str = "/mcp") -> str:
        return f"http://127.0.0.1:{self.port}{path}"

    def close(self) -> None:
        self._sock.close()


def _sse_events(body: str) -> dict[str, list[str]]:
    events: dict[str, list[str]] = {}
    for block in body.split("\n\n"):
        name = None
        data = None
        for line in block.splitlines():
            if line.startswith("event: "):
                name = line[len("event: ") :]
            elif line.startswith("data: "):
                data = line[len("data: ") :]
        if name and data is not None:
            events.setdefault(name, []).append(data)
    return events


def _chat_body(user_input: str, messages: list[dict[str, str]] | None = None) -> dict[str, Any]:
    history = list(messages or [])
    history.append({"role": "user", "content": user_input})
    return {**OFFLINE, "messages": history}


def _stream(path: str, payload: dict[str, Any]) -> dict[str, list[str]]:
    with _client().stream("POST", path, json=payload) as response:
        assert response.status_code == 200
        return _sse_events("".join(response.iter_text()))


def test_runtime_store_corrupt_is_store_corrupt_without_leaking_detail(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    app = create_app(InMemoryRepository(), backend="local")
    path = "/tmp/private/odi.db"
    problem = "database disk image is malformed"

    def fail_compare(_ids: list[str]) -> None:
        raise StoreCorrupt(path, [problem])

    monkeypatch.setattr(app.state.service, "compare_outcomes", fail_compare)
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {app.state.studio_token}"})
    with caplog.at_level(logging.WARNING, logger="agentic_odi_core.remote"):
        response = client.get("/api/compare", params={"outcome_ids": "o1,o2"})

    assert response.status_code == 500
    error = response.json()["error"]
    assert error["code"] == "store_corrupt"
    assert error["message"] == "The database failed its integrity check."
    assert error["suggestion"] == (
        "Restore a backup, then restart. The damaged file was left untouched."
    )
    assert path not in response.text
    assert problem not in response.text
    assert path in caplog.text
    assert problem in caplog.text


# ---------------------------------------------------------------------------
# /api/config
# ---------------------------------------------------------------------------


def test_config_returns_env_defaults(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # Isolate the per-user secret store so this assertion does not depend on a
    # key the developer happens to have saved (atomic-test rule in AGENTS.md).
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://llm:9999/v1")
    monkeypatch.setenv("AGENTIC_ODI_API_KEY", "secret-key")
    monkeypatch.setenv("AGENTIC_ODI_MODEL", "my-model")
    monkeypatch.setenv("AGENTIC_ODI_MCP_URL", "http://mcp:9999/mcp")

    response = _client().get("/api/config")

    assert response.status_code == 200
    # The endpoint and model are defaults; the key is not: it is held by the
    # sidecar's write-only store and reported only as a state.
    assert response.json()["defaults"] == {
        "base_url": "http://llm:9999/v1",
        "api_key": "",
        "model_name": "my-model",
        "mcp_url": "http://mcp:9999/mcp",
    }
    # Whatever the environment holds, the browser must not be able to read it
    # out of this response.
    assert "secret-key" not in response.text
    assert response.json()["model_key"] == {"configured": False, "set_at": None}


def test_config_uses_streamlit_compatible_fallbacks(monkeypatch: pytest.MonkeyPatch) -> None:
    for var in (
        "AGENTIC_ODI_BASE_URL",
        "AGENTIC_ODI_API_KEY",
        "AGENTIC_ODI_MODEL",
        "AGENTIC_ODI_MCP_URL",
    ):
        monkeypatch.delenv(var, raising=False)

    defaults = _client().get("/api/config").json()["defaults"]

    assert defaults == {
        "base_url": "http://localhost:8001/v1",
        "api_key": "",
        "model_name": "local-tools-model",
        "mcp_url": "http://localhost:8000/mcp",
    }


def _patch_load_model_key(monkeypatch: pytest.MonkeyPatch, value):
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.load_model_key",
        lambda: value,
    )


def test_with_stored_key_uses_stored_key_for_configured_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://configured:9/v1")
    _patch_load_model_key(monkeypatch, "sk-stored")
    assert _with_stored_key("", "http://configured:9/v1") == "sk-stored"


def test_with_stored_key_withholds_stored_key_for_foreign_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://configured:9/v1")
    _patch_load_model_key(monkeypatch, "sk-stored")
    # A custom or foreign origin must never receive the stored key.
    assert _with_stored_key("", "http://evil:1/v1") == ""


def test_with_stored_key_uses_request_key_when_present(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://configured:9/v1")
    _patch_load_model_key(monkeypatch, "sk-stored")
    assert _with_stored_key("sk-client", "http://evil:1/v1") == "sk-client"


def test_with_stored_key_treats_the_local_sentinel_as_empty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://configured:9/v1")
    _patch_load_model_key(monkeypatch, "sk-stored")
    # The SPA's shipped placeholder must not short-circuit the fill: after a
    # reload it is what the browser sends, and the stored key is the answer.
    assert _with_stored_key("local", "http://configured:9/v1") == "sk-stored"


def test_with_stored_key_preserves_the_sentinel_for_a_foreign_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://configured:9/v1")
    _patch_load_model_key(monkeypatch, "sk-stored")
    # Foreign origin: nothing is filled and nothing leaks; the supplied
    # sentinel is returned exactly as supplied.
    assert _with_stored_key("local", "http://evil:1/v1") == "local"


def test_with_stored_key_withholds_the_configured_key_from_a_foreign_origin(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://configured:9/v1")
    monkeypatch.setenv("AGENTIC_ODI_API_KEY", "sk-operator-DO-NOT-LEAK")
    _patch_load_model_key(monkeypatch, None)
    # The profile's own key is a credential too: a caller that supplies a foreign
    # base_url must not receive it either.
    assert _with_stored_key("", "http://evil:1/v1") == ""


def test_with_stored_key_falls_back_to_default_api_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://configured:9/v1")
    _patch_load_model_key(monkeypatch, None)
    # No stored key: fall back to the profile default api key ("local").
    assert _with_stored_key("", "http://configured:9/v1") == "local"


def test_with_stored_key_treats_store_failure_as_no_stored_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_BASE_URL", "http://configured:9/v1")

    from agentic_odi_studio_api.studio.secrets import SecretStoreError

    # The throw happens inside the lambda body, so it is raised when
    # load_model_key is called, not when it is patched.
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.load_model_key",
        lambda: (_ for _ in ()).throw(SecretStoreError("unwritable")),
    )
    # Store failure is treated as no stored key: fall back to the default.
    assert _with_stored_key("", "http://configured:9/v1") == "local"


# ---------------------------------------------------------------------------
# /api/health/*
# ---------------------------------------------------------------------------


def test_mcp_health_unreachable() -> None:
    response = _client().post("/api/health/mcp", json={"mcp_url": _closed_url("/mcp")})

    assert response.status_code == 200
    assert response.json() == {"reachable": False}


def test_mcp_health_reachable() -> None:
    server = _ListeningSocket()
    try:
        response = _client().post("/api/health/mcp", json={"mcp_url": server.url()})
        assert response.json() == {"reachable": True}
    finally:
        server.close()


def test_llm_health_offline() -> None:
    response = _client().post(
        "/api/health/llm",
        json={"base_url": _closed_url("/v1"), "api_key": "k", "model": "m"},
    )

    assert response.status_code == 200
    body = response.json()
    assert body["healthy"] is False
    assert body["message"] == "LLM server offline (Local Studio Mode enabled)"


# ---------------------------------------------------------------------------
# /api/canvas
# ---------------------------------------------------------------------------


def test_canvas_falls_back_to_seed_when_mcp_unreachable() -> None:
    response = _mcp_client().get("/api/canvas", params={"mcp_url": _closed_url("/mcp")})

    assert response.status_code == 200
    body = response.json()
    assert body["source"] == "seed"
    assert body["jobs"][0]["id"] == "JOB-402"
    assert len(body["steps"]) == 8
    assert len(body["outcomes"]) == 3
    assert body["outcomes"][0]["id"] == "O-1"
    assert body["outcomes"][0]["opportunity_score"] == 15.3
    assert body["outcomes"][0]["evidence"].startswith("Customer Call #104")


# ---------------------------------------------------------------------------
# /api/chat (SSE)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("prompt", "expected"),
    [
        ("Give me the ODI Stage-by-Stage guidelines.", "ODI, stage by stage"),
        ("Simulate the impact of an Auto-Sync Agent.", "Simulate the bet by hand"),
        ("Show me the evidence from a customer call.", "Evidence needs a source"),
    ],
)
def test_chat_offline_fallbacks_stream_deltas_and_message(prompt: str, expected: str) -> None:
    events = _stream("/api/chat", _chat_body(prompt))

    assert "delta" in events
    assert "message" in events
    content = json.loads(events["message"][-1])["content"]
    assert expected in content
    streamed = "".join(json.loads(d)["text"] for d in events["delta"])
    assert streamed == content


def test_chat_offline_default_points_at_manual_work() -> None:
    events = _stream("/api/chat", _chat_body("hello world"))

    content = json.loads(events["message"][-1])["content"]
    assert "no model is reachable" in content.lower()
    assert "/capture" in content
    assert "/help" in content


def _delta_chunk(content: str | None = None, tool_calls: list[Any] | None = None) -> Any:
    return SimpleNamespace(
        choices=[
            SimpleNamespace(
                delta=SimpleNamespace(content=content, tool_calls=tool_calls),
            )
        ]
    )


class _FakeStream:
    def __init__(self, chunks: list[Any]) -> None:
        self._chunks = chunks

    def __aiter__(self) -> Any:
        async def _gen() -> Any:
            for chunk in self._chunks:
                yield chunk

        return _gen()


class _FakeCompletions:
    def __init__(self, streams: list[_FakeStream]) -> None:
        self._streams = streams
        self.calls: list[dict[str, Any]] = []

    async def create(self, **kwargs: Any) -> _FakeStream:
        self.calls.append(kwargs)
        return self._streams.pop(0)


class _FakeOpenAI:
    def __init__(self, streams: list[_FakeStream], **kwargs: Any) -> None:
        self.chat = SimpleNamespace(completions=_FakeCompletions(streams))


class _FakeMcpClient:
    calls: list[tuple[str, dict[str, Any]]] = []

    def __init__(self, transport: object) -> None:
        self.transport = transport

    async def __aenter__(self) -> _FakeMcpClient:
        return self

    async def __aexit__(self, *exc: Any) -> bool:
        return False

    async def list_tools(self) -> list[Any]:
        return [
            SimpleNamespace(
                name="get_jobs",
                description="List jobs",
                input_schema={"type": "object", "properties": {}},
            )
        ]

    async def call_tool(self, name: str, arguments: dict[str, Any]) -> str:
        _FakeMcpClient.calls.append((name, arguments))
        return '[{"id": "JOB-402"}]'


def test_chat_live_tool_loop_emits_tool_and_final_message(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import agentic_odi_studio_api.studio.chat as chat
    import agentic_odi_studio_api.studio.mcp_data as mcp_data

    async def _healthy(*args: Any, **kwargs: Any) -> tuple[bool, str]:
        return True, "ok"

    tool_delta = SimpleNamespace(
        index=0,
        id="call_1",
        function=SimpleNamespace(name="get_jobs", arguments="{}"),
    )
    streams = [
        _FakeStream([_delta_chunk(tool_calls=[tool_delta])]),
        _FakeStream([_delta_chunk("Listing "), _delta_chunk("jobs now.")]),
    ]
    _FakeMcpClient.calls = []

    monkeypatch.setattr(chat, "check_llm_health", _healthy)
    monkeypatch.setattr(mcp_data, "McpClient", _FakeMcpClient)
    monkeypatch.setattr(chat, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(chat, "AsyncOpenAI", lambda **kwargs: _FakeOpenAI(streams, **kwargs))

    events = _stream("/api/chat", _chat_body("list the jobs"))

    assert "tool" in events
    assert json.loads(events["tool"][0])["name"] == "get_jobs"
    assert json.loads(events["message"][-1])["content"] == "Listing jobs now."
    assert "canvas_dirty" in events
    assert json.loads(events["canvas_dirty"][-1])["value"] is True
    assert _FakeMcpClient.calls == [("get_jobs", {})]


def test_chat_live_without_tools_streams_plain_reply(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import agentic_odi_studio_api.studio.chat as chat
    import agentic_odi_studio_api.studio.mcp_data as mcp_data

    async def _healthy(*args: Any, **kwargs: Any) -> tuple[bool, str]:
        return True, "ok"

    streams = [_FakeStream([_delta_chunk("Just "), _delta_chunk("talking.")])]

    monkeypatch.setattr(chat, "check_llm_health", _healthy)
    monkeypatch.setattr(mcp_data, "McpClient", _FakeMcpClient)
    monkeypatch.setattr(chat, "is_endpoint_reachable", lambda url, timeout: True)
    monkeypatch.setattr(chat, "AsyncOpenAI", lambda **kwargs: _FakeOpenAI(streams, **kwargs))

    events = _stream("/api/chat", _chat_body("hi"))

    assert json.loads(events["message"][-1])["content"] == "Just talking."
    assert "canvas_dirty" not in events


# ---------------------------------------------------------------------------
# /api/steps and /api/outcomes (MCP passthrough)
# ---------------------------------------------------------------------------


def test_add_step_surfaces_mcp_failure_as_502() -> None:
    response = _mcp_client().post(
        "/api/steps",
        json={
            "mcp_url": _closed_url("/mcp"),
            "job_id": "JOB-402",
            "name": "9. Ship it",
            "order": 9,
        },
    )

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "mcp_unreachable"


def test_get_steps_fetches_jobs_concurrently_and_keeps_job_order(monkeypatch) -> None:
    from agentic_odi_studio_api.studio import router as studio_router

    in_flight = 0
    max_in_flight = 0

    async def _call_mcp_tool(mcp_url: str, tool: str, arguments: dict[str, Any]) -> str:
        nonlocal in_flight, max_in_flight
        if tool == "get_jobs":
            return json.dumps([{"id": "j1"}, {"id": "j2"}, {"id": "j3"}])
        in_flight += 1
        max_in_flight = max(max_in_flight, in_flight)
        try:
            await asyncio.sleep(0.02)
            return json.dumps([{"id": f"step-{arguments['job_id']}"}])
        finally:
            in_flight -= 1

    monkeypatch.setattr(studio_router, "call_mcp_tool", _call_mcp_tool)

    response = _mcp_client().get("/api/steps", params={"mcp_url": "http://mcp"})

    assert response.status_code == 200
    # Job order decides step order even though the per-job calls race.
    assert [step["id"] for step in response.json()["result"]] == ["step-j1", "step-j2", "step-j3"]
    assert max_in_flight > 1


def test_add_outcome_surfaces_mcp_failure_as_502() -> None:
    response = _mcp_client().post(
        "/api/outcomes",
        json={
            "mcp_url": _closed_url("/mcp"),
            "job_id": "JOB-402",
            "statement": "Minimize the time to ship",
            "importance": 8.5,
            "satisfaction": 3.5,
        },
    )

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "mcp_unreachable"


# ---------------------------------------------------------------------------
# /api/canvas, /api/steps, /api/outcomes (local backend)
# ---------------------------------------------------------------------------


def test_canvas_reads_local_repository() -> None:
    repo = InMemoryRepository()
    service = ODIService(repo)
    job = service.add_job(name="Local job", description="Stored locally")
    service.add_outcome(
        job_id=job.id,
        statement="Minimize the time it takes to deploy when releasing",
        importance=8.0,
        satisfaction=3.0,
    )
    service.add_step(job_id=job.id, name="Local step", order=1)
    service.add_evidence(
        source_name="Gong",
        source_kind="mcp",
        name="Call with Ada",
        content="Deploys break whenever a secret rotates.",
        job_id=job.id,
    )

    body = TestClient(create_app(repo)).get("/api/canvas").json()

    assert body["source"] == "local"
    assert body["jobs"][0]["id"] == job.id
    assert body["steps"][0]["name"] == "Local step"
    assert body["outcomes"][0]["statement"] == "Minimize the time it takes to deploy when releasing"
    assert body["evidence"][0]["name"] == "Call with Ada"


def test_promote_evidence_creates_a_scored_outcome() -> None:
    repo = InMemoryRepository()
    service = ODIService(repo)
    job = service.add_job(name="Local job")
    item = service.add_evidence(
        source_name="Gong",
        source_kind="mcp",
        name="Call with Ada",
        content="Third time staging broke after a secret rotation.",
        job_id=job.id,
        confidence="verified",
    )

    response = TestClient(create_app(repo)).post(
        f"/api/evidence/{item.id}/promote",
        json={
            "target": "outcome",
            "job_id": job.id,
            "statement": "Minimize the time it takes to sync a secret across environments when rotating keys",
            "importance": 9,
            "satisfaction": 2,
        },
    )

    assert response.status_code == 200
    outcome = response.json()["result"]
    assert (
        outcome["statement"]
        == "Minimize the time it takes to sync a secret across environments when rotating keys"
    )
    assert outcome["importance"] == 9
    assert outcome["satisfaction"] == 2
    assert outcome["opportunity_score"] == 16


def test_promote_unknown_evidence_is_a_404() -> None:
    repo = InMemoryRepository()
    job = ODIService(repo).add_job(name="Local job")

    response = TestClient(create_app(repo)).post(
        "/api/evidence/missing/promote",
        json={
            "target": "outcome",
            "job_id": job.id,
            "statement": "Minimize the time it takes to sync a secret across environments when rotating keys",
            "importance": 9,
            "satisfaction": 2,
        },
    )

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "not_found"


def test_post_step_uses_local_service() -> None:
    repo = InMemoryRepository()
    job = ODIService(repo).add_job(name="Local job")
    ODIService(repo).add_outcome(
        job_id=job.id,
        statement="Minimize the time it takes to deploy when releasing",
        importance=8.0,
        satisfaction=3.0,
    )

    response = TestClient(create_app(repo)).post(
        "/api/steps",
        json={"mcp_url": "http://unused", "job_id": job.id, "name": "Ship it", "order": 2},
    )

    assert response.status_code == 200
    assert ODIService(repo).get_job_map(job.id)[0].name == "Ship it"


def test_post_job_rejects_an_invalid_name() -> None:
    response = _client().post("/api/jobs", json={"mcp_url": "http://unused", "name": "Jo"})

    assert response.status_code == 422


def test_post_outcome_uses_local_service() -> None:
    repo = InMemoryRepository()
    job = ODIService(repo).add_job(name="Local job")

    response = TestClient(create_app(repo)).post(
        "/api/outcomes",
        json={
            "mcp_url": "http://unused",
            "job_id": job.id,
            "statement": "Minimize the time to ship a release when the build is green",
            "importance": 9.0,
            "satisfaction": 4.0,
        },
    )

    assert response.status_code == 200
    assert (
        ODIService(repo).get_outcomes(job.id)[0].statement
        == "Minimize the time to ship a release when the build is green"
    )


def test_outcome_validation_names_the_field() -> None:
    repo = InMemoryRepository()
    job = ODIService(repo).add_job(name="Local job")
    client = TestClient(create_app(repo))

    # A malformed statement is attributed to the statement field.
    bad_statement = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "http://unused",
            "job_id": job.id,
            "statement": "fast",
            "importance": 8.0,
            "satisfaction": 3.0,
        },
    )
    assert bad_statement.status_code == 422
    assert bad_statement.json()["error"]["code"] == "validation"
    assert bad_statement.json()["error"]["field"] == "statement"

    # An out-of-range rating is attributed to the rating it names. The create
    # schema clamps scores itself, so an out-of-range score reaches the service
    # through the update path.
    outcome = client.post(
        "/api/outcomes",
        json={
            "mcp_url": "http://unused",
            "job_id": job.id,
            "statement": "Minimize the time it takes to ship a release when the build is green",
            "importance": 8.0,
            "satisfaction": 3.0,
        },
    ).json()
    out_of_range = client.patch(
        f"/api/outcomes/{outcome['id']}",
        json={"importance": 42},
    )
    assert out_of_range.status_code == 422
    assert out_of_range.json()["error"]["code"] == "out_of_range"
    assert out_of_range.json()["error"]["field"] == "importance"


# ---------------------------------------------------------------------------
# /api/changelog
# ---------------------------------------------------------------------------


def test_get_changelog_returns_parsed_or_fallback_data() -> None:
    response = _client().get("/api/changelog")
    assert response.status_code == 200
    data = response.json()
    assert "releases" in data
    assert len(data["releases"]) > 0
    release = data["releases"][0]
    assert "version" in release
    assert "date" in release
    assert "categories" in release


def test_parse_changelog_accepts_standard_keepachangelog_format() -> None:
    content = "## [1.2.3] - 2024-01-01\n\n### Features\n\n- dash item\n* star item\n"

    assert parse_changelog_markdown(content) == [
        {
            "version": "1.2.3",
            "date": "2024-01-01",
            "categories": [{"name": "Features", "items": ["dash item", "star item"]}],
        }
    ]


def test_parse_changelog_preserves_date_with_compare_links_and_url_parentheses() -> None:
    content = (
        "## [1.2.3](https://example.test/a_(b)) (2024-01-01)\n\n"
        "- item one\n\n"
        "## [1.2.2](https://example.test/compare/v1.2.1...v1.2.2) (2023-12-31)\n\n"
        "- item two\n"
    )

    assert parse_changelog_markdown(content) == [
        {
            "version": "1.2.3",
            "date": "2024-01-01",
            "categories": [{"name": "General", "items": ["item one"]}],
        },
        {
            "version": "1.2.2",
            "date": "2023-12-31",
            "categories": [{"name": "General", "items": ["item two"]}],
        },
    ]


def test_get_changelog_returns_empty_when_no_file_found(monkeypatch) -> None:
    monkeypatch.setattr(changelog_module, "find_changelog_path", lambda: None)

    assert get_changelog() == {"releases": []}


# ---------------------------------------------------------------------------
# /api/memory and /api/conversations
# ---------------------------------------------------------------------------


def _stream_with(client: TestClient, path: str, payload: dict[str, Any]) -> dict[str, list[str]]:
    with client.stream("POST", path, json=payload) as response:
        assert response.status_code == 200
        return _sse_events("".join(response.iter_text()))


def test_memory_observation_crud() -> None:
    client = _client()

    created = client.post(
        "/api/observations",
        json={"category": "career", "text": "Owns activation."},
    )
    assert created.status_code == 200
    observation = created.json()["observation"]
    assert observation["status"] == "proposed"
    assert observation["category"] == "career"

    listed = client.get("/api/observations").json()["observations"]
    assert [item["id"] for item in listed] == [observation["id"]]

    patched = client.patch(
        f"/api/observations/{observation['id']}",
        json={"status": "confirmed", "text": "Owns activation end to end."},
    )
    assert patched.status_code == 200
    assert patched.json()["observation"]["status"] == "confirmed"
    assert patched.json()["observation"]["text"] == "Owns activation end to end."

    assert client.delete(f"/api/observations/{observation['id']}").status_code == 200
    assert client.get("/api/observations").json()["observations"] == []
    assert client.delete(f"/api/observations/{observation['id']}").status_code == 404


def test_the_legacy_memory_paths_still_answer() -> None:
    """Clients written against ``/api/memory/observations`` keep working."""
    client = _client()

    created = client.post(
        "/api/memory/observations",
        json={"category": "career", "text": "Owns activation."},
    )
    assert created.status_code == 200
    observation_id = created.json()["observation"]["id"]
    assert client.get("/api/memory/observations").json()["observations"][0]["id"] == observation_id
    assert client.delete("/api/memory").status_code == 200


def test_observations_reject_unknown_category_and_blank_text() -> None:
    client = _client()

    assert (
        client.post("/api/observations", json={"category": "nonsense", "text": "x"}).status_code
        == 422
    )
    assert (
        client.post("/api/observations", json={"category": "career", "text": "   "}).status_code
        == 422
    )


def test_pm_authored_context_can_start_confirmed() -> None:
    client = _client()
    response = client.post(
        "/api/observations",
        json={"category": "opportunity", "text": "Activation is the bet.", "confirmed": True},
    )
    assert response.status_code == 200
    assert response.json()["observation"]["status"] == "confirmed"


def test_an_observation_carries_a_subject_and_can_be_filtered_by_it() -> None:
    client = _client()
    attached = client.post(
        "/api/memory/observations",
        json={
            "kind": "opportunity",
            "text": "Activation is stuck.",
            "subject_type": "outcome",
            "subject_id": "O-12",
        },
    )
    assert attached.status_code == 200
    observation = attached.json()["observation"]
    assert observation["subject_type"] == "outcome"
    assert observation["subject_id"] == "O-12"

    client.post(
        "/api/memory/observations",
        json={
            "kind": "opportunity",
            "text": "Retention is stuck.",
            "subject_type": "outcome",
            "subject_id": "O-13",
        },
    )
    client.post("/api/memory/observations", json={"kind": "career", "text": "Owns activation."})

    filtered = client.get("/api/memory/observations?subject_type=outcome&subject_id=O-12").json()[
        "observations"
    ]
    assert [item["text"] for item in filtered] == ["Activation is stuck."]


def test_an_unknown_subject_type_is_a_422() -> None:
    client = _client()
    response = client.post(
        "/api/memory/observations",
        json={
            "kind": "opportunity",
            "text": "Activation is stuck.",
            "subject_type": "planet",
            "subject_id": "O-12",
        },
    )
    assert response.status_code == 422


def test_repeating_an_observation_does_not_duplicate_it() -> None:
    client = _client()
    body = {
        "kind": "opportunity",
        "text": "Activation is stuck.",
        "subject_type": "outcome",
        "subject_id": "O-12",
    }
    first = client.post("/api/memory/observations", json=body).json()["observation"]
    second = client.post("/api/memory/observations", json=body).json()["observation"]

    assert second["id"] == first["id"]
    assert len(client.get("/api/memory/observations").json()["observations"]) == 1


def test_conversation_endpoints_and_chat_persistence() -> None:
    client = _client()

    assert client.get("/api/conversations/latest").json() == {
        "conversation": None,
        "turns": [],
    }

    events = _stream_with(client, "/api/chat", _chat_body("hello there"))
    conversation = json.loads(events["conversation"][0])
    assert conversation["id"]
    assert conversation["title"] == "hello there"

    latest = client.get("/api/conversations/latest").json()
    assert latest["conversation"]["id"] == conversation["id"]
    assert [turn["role"] for turn in latest["turns"]] == ["user", "assistant"]


def test_active_conversation_preference_round_trips_in_sidecar() -> None:
    client = _client()
    assert client.get("/api/session/conversation").json() == {"conversation_id": None}

    assert client.put("/api/session/conversation", json={"conversation_id": "c-1"}).json() == {
        "conversation_id": "c-1"
    }
    assert client.get("/api/session/conversation").json() == {"conversation_id": "c-1"}

    assert client.put("/api/session/conversation", json={"conversation_id": None}).json() == {
        "conversation_id": None
    }


def test_chat_resumes_an_existing_conversation() -> None:
    client = _client()
    created = client.post("/api/conversations").json()["conversation"]

    events = _stream_with(
        client,
        "/api/chat",
        {**_chat_body("second message"), "conversation_id": created["id"]},
    )
    conversation = json.loads(events["conversation"][0])
    assert conversation["id"] == created["id"]
    latest = client.get("/api/conversations/latest").json()
    assert len(latest["turns"]) == 2


def test_the_conversation_list_is_empty_before_the_first_chat() -> None:
    client = _client()

    response = client.get("/api/conversations")

    assert response.status_code == 200
    assert response.json() == {"conversations": []}


def test_the_conversation_list_leads_with_the_most_recent_thread() -> None:
    client = _client()
    first = client.post("/api/conversations").json()["conversation"]["id"]
    second = client.post("/api/conversations").json()["conversation"]["id"]

    listed = client.get("/api/conversations").json()["conversations"]

    assert [item["id"] for item in listed] == [second, first]


def test_the_conversation_list_reports_the_turns_a_chat_persisted() -> None:
    client = _client()
    events = _stream_with(client, "/api/chat", _chat_body("hello there"))
    conversation_id = json.loads(events["conversation"][0])["id"]

    item = client.get("/api/conversations").json()["conversations"][0]

    assert set(item) == {"id", "title", "created_at", "updated_at", "head_id", "turn_count"}
    assert item["id"] == conversation_id
    assert item["title"] == "hello there"
    assert item["turn_count"] == 2


def test_clear_memory_removes_conversations_and_observations() -> None:
    client = _client()
    _stream_with(client, "/api/chat", _chat_body("hello"))
    client.post("/api/observations", json={"category": "career", "text": "Owns activation."})

    assert client.delete("/api/memory").status_code == 200
    assert client.get("/api/conversations/latest").json() == {
        "conversation": None,
        "turns": [],
    }
    assert client.get("/api/memory/observations").json()["observations"] == []
