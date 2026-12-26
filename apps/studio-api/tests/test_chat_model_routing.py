"""Tests for Auto ModelRouter integration and explainability in POST /api/chat."""

from __future__ import annotations

import json
from typing import Any

from agentic_odi_studio_api.app import create_app
from fastapi.testclient import TestClient


def _client(tmp_path, monkeypatch) -> TestClient:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_SETTINGS", str(tmp_path / "studio.json"))
    monkeypatch.setenv("AGENTIC_ODI_DB", str(tmp_path / "odi.db"))
    return TestClient(create_app())


def _parse_sse(raw: str) -> list[tuple[str, dict[str, Any]]]:
    events: list[tuple[str, dict[str, Any]]] = []
    event_name = ""
    for line in raw.splitlines():
        if line.startswith("event: "):
            event_name = line[len("event: ") :].strip()
        elif line.startswith("data: "):
            events.append((event_name, json.loads(line[len("data: ") :])))
    return events


def test_chat_auto_without_keys_or_local_emits_deterministic_with_reason(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.list_models",
        lambda *_args, **_kwargs: _async_return(([], "offline")),
    )
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.is_endpoint_reachable",
        lambda *_args, **_kwargs: False,
    )
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.chat.check_llm_health",
        lambda *_args, **_kwargs: _async_return((False, "offline")),
    )
    monkeypatch.setattr(
        "agentic_odi_core.router.LocalOpenAIEngine.is_available",
        lambda _self: False,
    )

    client = _client(tmp_path, monkeypatch)
    res = client.post(
        "/api/chat",
        json={
            "base_url": "http://localhost:8001/v1",
            "model": "local-tools-model",
            "mcp_url": "http://localhost:8000/mcp",
            "model_selection": "auto",
            "messages": [{"role": "user", "content": "Hello"}],
        },
    )
    assert res.status_code == 200
    events = _parse_sse(res.text)
    tier_frames = [
        data for name, data in events if name == "status" and data.get("phase") == "tier"
    ]
    assert tier_frames
    frame = tier_frames[0]
    assert frame["tier"] == "deterministic"
    assert frame["provider"] == "deterministic"
    assert frame["is_local"] is False
    assert "reason" in frame and frame["reason"]


def test_chat_tier_frame_reports_effective_deterministic_when_cloud_unhealthy(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.list_models",
        lambda *_args, **_kwargs: _async_return(([], "offline")),
    )
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.is_endpoint_reachable",
        lambda *_args, **_kwargs: False,
    )
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.chat.check_llm_health",
        lambda *_args, **_kwargs: _async_return((False, "upstream 503")),
    )
    monkeypatch.setattr(
        "agentic_odi_core.router.LocalOpenAIEngine.is_available",
        lambda _self: False,
    )

    client = _client(tmp_path, monkeypatch)
    assert (
        client.put("/api/providers/anthropic/key", json={"value": "sk-ant-test"}).status_code == 200
    )

    res = client.post(
        "/api/chat",
        json={
            "base_url": "http://localhost:8001/v1",
            "model": "local-tools-model",
            "mcp_url": "http://localhost:8000/mcp",
            "model_selection": "auto",
            "messages": [{"role": "user", "content": "Hello"}],
        },
    )
    assert res.status_code == 200
    events = _parse_sse(res.text)
    frame = [data for name, data in events if name == "status" and data.get("phase") == "tier"][0]
    assert frame["tier"] == "deterministic"
    assert frame["provider"] == "deterministic"
    assert frame["model"] == "deterministic"
    assert frame["is_local"] is False
    assert frame["requested_provider"] == "anthropic"
    assert "unreachable" in frame["reason"].lower()


def test_custom_key_never_sent_after_custom_origin_changes(tmp_path, monkeypatch) -> None:
    captured_keys: list[str] = []

    async def fake_health(base_url: str, api_key: str, model: str):
        captured_keys.append(api_key)
        return False, "offline"

    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.list_models",
        lambda *_args, **_kwargs: _async_return(([], "offline")),
    )
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.is_endpoint_reachable",
        lambda *_args, **_kwargs: False,
    )
    monkeypatch.setattr("agentic_odi_studio_api.studio.chat.check_llm_health", fake_health)
    monkeypatch.setattr(
        "agentic_odi_core.router.LocalOpenAIEngine.is_available",
        lambda _self: False,
    )

    client = _client(tmp_path, monkeypatch)
    # Save custom endpoint A with secret key
    res = client.put(
        "/api/models/preferences",
        json={
            "custom_provider": {
                "base_url": "https://endpoint-a.example.com/v1",
                "model": "model-a",
                "label": "Custom",
            },
            "custom_api_key": "sk-secret-for-a",
        },
    )
    assert res.status_code == 200

    # Switch to custom endpoint B without providing a new key -> key for A must be cleared
    res2 = client.put(
        "/api/models/preferences",
        json={
            "custom_provider": {
                "base_url": "https://endpoint-b.example.com/v1",
                "model": "model-b",
                "label": "Custom",
            },
        },
    )
    assert res2.status_code == 200
    custom_item = next(p for p in res2.json()["providers"] if p["id"] == "custom")
    assert custom_item["key_configured"] is False

    chat_res = client.post(
        "/api/chat",
        json={
            "base_url": "http://localhost:8001/v1",
            "model": "local-tools-model",
            "mcp_url": "http://localhost:8000/mcp",
            "model_selection": "custom:model-b",
            "messages": [{"role": "user", "content": "Hello"}],
        },
    )
    assert chat_res.status_code == 200
    assert captured_keys == [""]


async def _async_return(value):
    return value
