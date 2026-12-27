"""Tests for per-provider write-only secrets and StudioSettings model preferences."""

from __future__ import annotations

import stat

from agentic_odi_core import DEFAULT_PROVIDER_PRIORITY
from agentic_odi_studio_api.studio import secrets
from agentic_odi_studio_api.studio.settings import StudioSettings


def test_provider_keys_are_write_only_and_never_returned_in_status(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))

    set_at = secrets.set_provider_key("anthropic", "sk-ant-secret-123")
    assert set_at
    assert secrets.load_provider_key("anthropic") == "sk-ant-secret-123"

    status = secrets.provider_keys_status(["anthropic", "openai"])
    assert status["anthropic"]["configured"] is True
    assert status["anthropic"]["set_at"] == set_at
    assert "value" not in status["anthropic"]
    assert "sk-ant-secret-123" not in str(status)
    assert status["openai"] == {"configured": False, "set_at": None}

    mode = stat.S_IMODE(secrets.secrets_path().stat().st_mode)
    assert mode == 0o600

    assert secrets.delete_provider_key("anthropic") is True
    assert secrets.load_provider_key("anthropic") is None
    assert secrets.delete_provider_key("anthropic") is False


def test_legacy_model_key_falls_back_for_custom_provider_and_deletes_cleanly(
    tmp_path, monkeypatch
) -> None:
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    secrets.set_model_key("sk-legacy-custom-999")
    assert secrets.load_provider_key("custom") == "sk-legacy-custom-999"
    assert secrets.provider_keys_status(["custom"])["custom"]["configured"] is True

    assert secrets.delete_provider_key("custom") is True
    assert secrets.load_provider_key("custom") is None
    assert secrets.provider_keys_status(["custom"])["custom"]["configured"] is False
    assert secrets.model_key_status()["configured"] is False


def test_concurrent_provider_key_writes_do_not_drop_keys(tmp_path, monkeypatch) -> None:
    from concurrent.futures import ThreadPoolExecutor

    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    providers = ["anthropic", "openai", "google", "openrouter", "mistral"]

    with ThreadPoolExecutor(max_workers=5) as pool:
        list(pool.map(lambda pid: secrets.set_provider_key(pid, f"sk-{pid}"), providers))

    status = secrets.provider_keys_status(providers)
    assert all(status[pid]["configured"] for pid in providers)


def test_studio_settings_model_preferences_default_to_auto(tmp_path) -> None:
    settings = StudioSettings(path=tmp_path / "studio.json")
    prefs = settings.get_model_preferences()
    assert prefs["selection"] == "auto"
    assert prefs["provider_priority"] == list(DEFAULT_PROVIDER_PRIORITY)
    assert prefs["custom_provider"] == {"base_url": "", "model": "", "label": "Custom"}

    updated = settings.update_model_preferences(
        selection="openai:gpt-5",
        provider_priority=["openai", "anthropic"],
        custom_provider={
            "base_url": "https://example.com/v1",
            "model": "my-model",
            "label": "Corp",
        },
    )
    assert updated["selection"] == "openai:gpt-5"
    assert updated["provider_priority"][:2] == ["openai", "anthropic"]
    assert updated["custom_provider"]["model"] == "my-model"

    # Second writer updates preferences; first writer calling update() must not clobber them
    second = StudioSettings(path=tmp_path / "studio.json")
    second.update_model_preferences(selection="anthropic:claude-sonnet-4-5")
    settings.update({"base_url": "http://localhost:8001/v1"})

    reloaded = StudioSettings(path=tmp_path / "studio.json")
    assert reloaded.get_model_preferences()["selection"] == "anthropic:claude-sonnet-4-5"
