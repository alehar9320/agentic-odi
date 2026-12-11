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


async def _async_return(value):
    return value
