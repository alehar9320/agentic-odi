"""The settings surface owns no secret; the write-only store does."""

from __future__ import annotations

import json

import pytest
from agentic_odi_core import InMemoryRepository
from agentic_odi_core.errors import ConfigurationError
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio.secrets import load_model_key, secrets_path
from agentic_odi_studio_api.studio.settings import StudioSettings, default_settings_path
from fastapi.testclient import TestClient

KEY = "sk-live-1234567890abcdef4f2a"


def _client(tmp_path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    # Both stores are per-user; isolate them so a developer's own key or
    # settings file cannot satisfy an assertion.
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.delenv("AGENTIC_ODI_STUDIO_SETTINGS", raising=False)
    return TestClient(
        create_app(InMemoryRepository(), settings=StudioSettings(tmp_path / "studio.json"))
    )


def test_the_form_handed_to_the_browser_has_no_field_named_api_key(tmp_path) -> None:
    settings = StudioSettings(tmp_path / "studio.json")

    redacted = settings.redacted()

    assert "api_key" not in redacted
    assert KEY not in json.dumps(redacted)


def test_settings_are_written_owner_readable_only(tmp_path) -> None:
    settings = StudioSettings(tmp_path / "studio.json")

    settings.update({"base_url": "http://llm:8001/v1", "model": "m", "api_key": KEY})
    path = tmp_path / "studio.json"

    assert path.stat().st_mode & 0o777 == 0o600
    stored = json.loads(path.read_text())
    assert stored["base_url"] == "http://llm:8001/v1"
    # A settings edit must never move the credential into this file.
    assert "api_key" not in stored


def test_settings_survive_a_restart(tmp_path) -> None:
    StudioSettings(tmp_path / "studio.json").update({"mcp_url": "http://mcp", "model": "m"})

    reopened = StudioSettings(tmp_path / "studio.json")

    assert reopened.redacted()["mcp_url"] == "http://mcp"
    assert reopened.redacted()["model"] == "m"


def test_an_empty_file_is_not_a_crash(tmp_path) -> None:
    path = tmp_path / "studio.json"
    path.write_text("", encoding="utf-8")

    assert StudioSettings(path).redacted() == {
        "base_url": "",
        "model": "",
        "mcp_url": "",
        "has_api_key": False,
        "masked": "",
    }


def test_a_corrupt_settings_file_fails_closed(tmp_path) -> None:
    path = tmp_path / "studio.json"
    original = (
        '{"base_url": "https://api.example.com/v1", "model": "m1", '
        '"mcp_url": "http://localhost:8000/mcp", BROKEN'
    )
    path.write_text(original, encoding="utf-8")

    with pytest.raises(ConfigurationError, match="studio.json"):
        StudioSettings(path)

    assert path.read_text(encoding="utf-8") == original


def test_a_non_object_settings_file_fails_closed(tmp_path) -> None:
    path = tmp_path / "studio.json"
    path.write_text('["not", "a", "dict"]', encoding="utf-8")

    with pytest.raises(ConfigurationError, match="studio.json"):
        StudioSettings(path)


def test_update_refuses_to_overwrite_a_file_corrupted_after_construction(tmp_path) -> None:
    path = tmp_path / "studio.json"
    settings = StudioSettings(path)
    settings.update({"base_url": "https://api.example.com/v1", "model": "m1"})
    corrupted = '{"base_url": "https://api.example.com/v1", BROKEN'
    path.write_text(corrupted, encoding="utf-8")

    with pytest.raises(ConfigurationError, match="studio.json"):
        settings.update({"model": "m2"})

    assert path.read_text(encoding="utf-8") == corrupted


def test_a_settings_edit_does_not_touch_the_key(tmp_path) -> None:
    settings = StudioSettings(tmp_path / "studio.json")

    settings.update({"api_key": KEY})
    settings.update({"model": "another-model"})

    assert settings.redacted()["model"] == "another-model"
    assert KEY not in json.dumps(settings.redacted())


def test_the_settings_home_is_the_profile_directory(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_SETTINGS", str(tmp_path / "elsewhere.json"))
    assert default_settings_path() == tmp_path / "elsewhere.json"

    monkeypatch.delenv("AGENTIC_ODI_STUDIO_SETTINGS", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    assert default_settings_path() == (
        tmp_path / "home" / ".config" / "agentic-odi" / "studio.json"
    )

    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    assert default_settings_path() == tmp_path / "xdg" / "agentic-odi" / "studio.json"


def test_the_settings_file_sits_beside_the_secret_store(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """One install, one directory: the key and the connection fields together."""
    monkeypatch.delenv("AGENTIC_ODI_STUDIO_SETTINGS", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))

    assert default_settings_path().parent == secrets_path().parent
    assert default_settings_path().name != secrets_path().name


# -- the routes the studio calls ---------------------------------------------


def test_get_settings_reports_only_that_a_key_is_set(tmp_path, monkeypatch) -> None:
    client = _client(tmp_path, monkeypatch)

    assert client.get("/api/settings").json()["has_api_key"] is False

    client.post("/api/settings", json={"api_key": KEY, "model": "m"})
    body = client.get("/api/settings").json()

    assert body["has_api_key"] is True
    assert body["masked"] == ""
    assert KEY not in client.get("/api/settings").text


def test_the_settings_form_writes_the_one_secret_store(tmp_path, monkeypatch) -> None:
    client = _client(tmp_path, monkeypatch)

    response = client.post("/api/settings", json={"api_key": KEY})

    assert response.status_code == 200
    assert load_model_key() == KEY


def test_post_settings_without_a_key_keeps_the_stored_one(tmp_path, monkeypatch) -> None:
    client = _client(tmp_path, monkeypatch)
    client.post("/api/settings", json={"api_key": KEY})

    updated = client.post("/api/settings", json={"base_url": "http://llm:8001/v1"}).json()

    assert updated["has_api_key"] is True
    assert updated["base_url"] == "http://llm:8001/v1"
    assert load_model_key() == KEY


def test_an_empty_key_is_rejected_and_the_stored_one_kept(tmp_path, monkeypatch) -> None:
    client = _client(tmp_path, monkeypatch)
    client.post("/api/settings", json={"api_key": KEY})

    response = client.post("/api/settings", json={"api_key": "   "})

    assert response.status_code == 422
    assert load_model_key() == KEY


def test_post_settings_rejects_empty_key_without_persisting_other_changes(
    tmp_path, monkeypatch
) -> None:
    client = _client(tmp_path, monkeypatch)
    client.post("/api/settings", json={"base_url": "http://original.example/v1"})

    response = client.post(
        "/api/settings", json={"base_url": "http://changed.example/v1", "api_key": ""}
    )

    assert response.status_code == 422
    assert client.get("/api/settings").json()["base_url"] == "http://original.example/v1"


def test_post_settings_rolls_back_settings_when_the_key_cannot_be_saved(
    tmp_path, monkeypatch
) -> None:
    client = _client(tmp_path, monkeypatch)
    client.post("/api/settings", json={"base_url": "http://original.example/v1"})
    blocker = tmp_path / "config" / "agentic-odi"
    blocker.parent.mkdir(parents=True, exist_ok=True)
    blocker.write_text("not a directory", encoding="utf-8")

    response = client.post(
        "/api/settings", json={"base_url": "http://changed.example/v1", "api_key": KEY}
    )

    assert response.status_code == 500
    assert client.get("/api/settings").json()["base_url"] == "http://original.example/v1"


def test_the_config_endpoint_still_leaks_nothing(tmp_path, monkeypatch) -> None:
    client = _client(tmp_path, monkeypatch)
    client.post("/api/settings", json={"api_key": KEY})

    assert KEY not in client.get("/api/config").text
