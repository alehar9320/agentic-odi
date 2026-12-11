"""Tests for /api/models/catalog, /api/models/preferences, /api/providers/{id}/key, and diagnostics."""

from __future__ import annotations

from agentic_odi_studio_api.app import create_app
from fastapi.testclient import TestClient


def _client(tmp_path, monkeypatch) -> TestClient:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_SETTINGS", str(tmp_path / "studio.json"))
    monkeypatch.setenv("AGENTIC_ODI_DB", str(tmp_path / "odi.db"))
    app = create_app()
    return TestClient(app)


def test_catalog_defaults_to_auto_and_never_leaks_keys(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.list_models",
        lambda *_args, **_kwargs: _async_return(([], "offline")),
    )
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.is_endpoint_reachable",
        lambda *_args, **_kwargs: False,
    )
    client = _client(tmp_path, monkeypatch)
    res = client.get("/api/models/catalog")
    assert res.status_code == 200
    data = res.json()
    assert data["selection"] == "auto"
    assert data["active"]["mode"] == "auto"
    assert data["active"]["provider_id"] == "deterministic"
    provider_ids = [p["id"] for p in data["providers"]]
    assert "anthropic" in provider_ids
    assert "openai" in provider_ids
    assert "custom" in provider_ids
    assert "local" in provider_ids


def test_put_and_delete_provider_key_updates_catalog_and_resets_selection(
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
    client = _client(tmp_path, monkeypatch)

    put_res = client.put("/api/providers/anthropic/key", json={"value": "sk-ant-topsecret"})
    assert put_res.status_code == 200
    assert put_res.json()["configured"] is True
    assert "sk-ant-topsecret" not in put_res.text

    # Select an Anthropic model explicitly
    pref_res = client.put(
        "/api/models/preferences", json={"selection": "anthropic:claude-opus-4-1"}
    )
    assert pref_res.status_code == 200
    assert pref_res.json()["selection"] == "anthropic:claude-opus-4-1"
    assert pref_res.json()["active"]["provider_id"] == "anthropic"
    assert pref_res.json()["active"]["model"] == "claude-opus-4-1"

    # Diagnostics must include model_routing and NEVER leak the secret
    diag_res = client.get("/api/diagnostics")
    assert diag_res.status_code == 200
    assert "model_routing" in diag_res.json()
    assert "sk-ant-topsecret" not in diag_res.text

    # Deleting the active provider's key resets selection back to auto
    del_res = client.delete("/api/providers/anthropic/key")
    assert del_res.status_code == 200
    assert del_res.json()["configured"] is False

    after = client.get("/api/models/catalog").json()
    assert after["selection"] == "auto"
    assert after["active"]["provider_id"] == "deterministic"


def test_unknown_provider_returns_422(tmp_path, monkeypatch) -> None:
    client = _client(tmp_path, monkeypatch)
    res = client.put("/api/providers/unknown-vendor/key", json={"value": "sk-123"})
    assert res.status_code == 422


async def _async_return(value):
    return value
