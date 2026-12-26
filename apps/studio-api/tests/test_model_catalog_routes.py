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


def test_diagnostics_uses_local_model_discovery_and_post_settings_preserves_preferences(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.list_models",
        lambda *_args, **_kwargs: _async_return((["nomic-embed-text", "llama-8b"], None)),
    )
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.is_endpoint_reachable",
        lambda *_args, **_kwargs: True,
    )
    client = _client(tmp_path, monkeypatch)

    # Save a model preference, then call POST /api/settings -> preferences must survive
    pref = client.put(
        "/api/models/preferences",
        json={
            "selection": "local:llama-8b",
            "provider_priority": ["local", "openai"],
        },
    )
    assert pref.status_code == 200
    local_provider = next(p for p in pref.json()["providers"] if p["id"] == "local")
    assert [m["id"] for m in local_provider["models"]] == ["llama-8b"]

    settings_res = client.post("/api/settings", json={"base_url": "http://localhost:8001/v1"})
    assert settings_res.status_code == 200

    diag = client.get("/api/diagnostics")
    assert diag.status_code == 200
    assert diag.json()["model_routing"]["model"] == "llama-8b"
    catalog = client.get("/api/models/catalog").json()
    assert catalog["selection"] == "local:llama-8b"
    assert catalog["priority_order"][:2] == ["local", "openai"]


def test_custom_endpoint_and_key_save_is_atomic_on_settings_failure(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.list_models",
        lambda *_args, **_kwargs: _async_return(([], "offline")),
    )
    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.router.is_endpoint_reachable",
        lambda *_args, **_kwargs: False,
    )
    client = _client(tmp_path, monkeypatch)

    ok = client.put(
        "/api/models/preferences",
        json={
            "custom_provider": {"base_url": "https://a.example.com/v1", "model": "m-a"},
            "custom_api_key": "sk-a",
        },
    )
    assert ok.status_code == 200

    # Simulate failure when persisting settings for endpoint B
    def boom(*_args, **_kwargs):
        raise RuntimeError("disk full")

    monkeypatch.setattr(
        "agentic_odi_studio_api.studio.settings.StudioSettings.update_model_preferences",
        boom,
    )
    try:
        client.put(
            "/api/models/preferences",
            json={
                "custom_provider": {"base_url": "https://b.example.com/v1", "model": "m-b"},
                "custom_api_key": "sk-b",
            },
        )
    except RuntimeError:
        pass

    from agentic_odi_studio_api.studio import secrets

    assert secrets.load_provider_key("custom", expected_origin="https://a.example.com") == "sk-a"
    assert secrets.load_provider_key("custom", expected_origin="https://b.example.com") is None


async def _async_return(value):
    return value
