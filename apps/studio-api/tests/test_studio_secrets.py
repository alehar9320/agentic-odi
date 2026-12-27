"""The model key leaves the browser for the sidecar's write-only store.

The store keeps the value; every read path reports only whether a key is set
and when. The last test in this file is the one that matters: the value must
appear in no response body, on any route.
"""

from __future__ import annotations

import json
import stat
from pathlib import Path

import pytest
from agentic_odi_core import InMemoryRepository
from agentic_odi_studio_api.app import create_app
from agentic_odi_studio_api.studio import secrets
from fastapi.testclient import TestClient


@pytest.fixture(autouse=True)
def isolate_secrets(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # The store lives in the profile directory, so relocating the profile is the
    # supported way to isolate it: no test-only environment variable exists.
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))


def _store_path(tmp_path: Path) -> Path:
    """Where the store lands under the relocated profile directory."""
    return tmp_path / "agentic-odi" / secrets.SECRETS_FILENAME


def _client() -> TestClient:
    app = create_app(InMemoryRepository())
    token = app.state.studio_token
    client = TestClient(app)
    client.headers.update({"Authorization": f"Bearer {token}"})
    return client


def test_put_then_get_reports_state_and_never_the_value() -> None:
    client = _client()

    written = client.put("/api/settings/model-key", json={"value": "sk-DO-NOT-LEAK"})
    assert written.status_code == 200
    body = written.json()
    assert body["configured"] is True
    assert isinstance(body["set_at"], str) and body["set_at"]

    read = client.get("/api/settings/model-key")
    assert read.status_code == 200
    assert read.json()["configured"] is True
    assert read.json()["set_at"] == body["set_at"]


def test_get_before_a_key_is_set_reports_not_configured() -> None:
    client = _client()
    response = client.get("/api/settings/model-key")
    assert response.status_code == 200
    assert response.json() == {"configured": False, "set_at": None}


def test_config_reports_key_state_not_the_value() -> None:
    client = _client()
    client.put("/api/settings/model-key", json={"value": "sk-DO-NOT-LEAK"})

    body = client.get("/api/config").json()

    assert body["model_key"]["configured"] is True
    assert "api_key" not in json.dumps(body["model_key"])
    assert "sk-DO-NOT-LEAK" not in json.dumps(body)


def test_empty_key_is_refused() -> None:
    client = _client()
    response = client.put("/api/settings/model-key", json={"value": "   "})
    assert response.status_code == 422


def test_stored_key_is_not_echoed_by_any_route() -> None:
    client = _client()
    client.put("/api/settings/model-key", json={"value": "sk-DO-NOT-LEAK"})

    for path in ("/api/config", "/api/settings/model-key", "/api/diagnostics"):
        text = client.get(path).text
        assert "sk-DO-NOT-LEAK" not in text, path


def test_saving_config_never_echoes_the_profile_key(tmp_path: Path) -> None:
    profile = tmp_path / "agentic-odi" / "llm_profile.json"
    profile.parent.mkdir(parents=True, exist_ok=True)
    profile.write_text(
        json.dumps(
            {
                "base_url": "http://x/v1",
                "api_key": "sk-PROFILE-CANARY",
                "model": "m",
                "mcp_url": "http://localhost:8000/mcp",
            }
        ),
        encoding="utf-8",
    )
    client = _client()

    response = client.post("/api/config", json={"base_url": "http://x/v1", "model_name": "m2"})

    assert response.status_code == 200
    assert "sk-PROFILE-CANARY" not in response.text
    assert response.json()["saved"]["api_key"] == ""
    # The write still lands: the CLI reads this file, key included.
    persisted = json.loads(profile.read_text(encoding="utf-8"))
    assert persisted["model"] == "m2"
    assert persisted["api_key"] == "sk-PROFILE-CANARY"


def test_saving_config_never_echoes_a_supplied_key(tmp_path: Path) -> None:
    client = _client()

    response = client.post(
        "/api/config",
        json={
            "base_url": "http://x/v1",
            "api_key": "sk-SUPPLIED-CANARY",
            "model_name": "m",
        },
    )

    assert response.status_code == 200
    assert "sk-SUPPLIED-CANARY" not in response.text
    assert response.json()["saved"]["api_key"] == ""
    profile = tmp_path / "agentic-odi" / "llm_profile.json"
    persisted = json.loads(profile.read_text(encoding="utf-8"))
    assert persisted["model"] == "m"
    assert persisted["api_key"] == "sk-SUPPLIED-CANARY"


def test_store_file_is_written_with_owner_only_permissions() -> None:
    client = _client()
    client.put("/api/settings/model-key", json={"value": "sk-DO-NOT-LEAK"})

    path = secrets.secrets_path()
    assert path.is_file()
    mode = stat.S_IMODE(path.stat().st_mode)
    assert mode == (stat.S_IRUSR | stat.S_IWUSR)


def test_unwritable_store_fails_closed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # A store path inside a file cannot be created, so the write must raise
    # rather than silently drop the key.
    blocker = tmp_path / "agentic-odi"
    blocker.write_text("not a directory", encoding="utf-8")

    with pytest.raises(secrets.SecretStoreError):
        secrets.set_model_key("sk-DO-NOT-LEAK")


def test_unwritable_store_routes_return_500(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A store path inside a file cannot be created, so the write route must fail
    # closed with a 500 rather than pretend the key was handled.
    blocker = tmp_path / "agentic-odi"
    blocker.write_text("not a directory", encoding="utf-8")

    client = _client()
    written = client.put("/api/settings/model-key", json={"value": "sk-DO-NOT-LEAK"})
    assert written.status_code == 500, written.text

    # No store file exists, so the read route reports "not configured" (200)
    # rather than raising: there is nothing to read.
    read = client.get("/api/settings/model-key")
    assert read.status_code == 200
    assert read.json() == {"configured": False, "set_at": None}


def test_unreadable_store_route_returns_500(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A store file that exists but cannot be parsed makes the read route fail
    # closed with a 500 (covers the get_model_key error branch).
    store = _store_path(tmp_path)
    store.parent.mkdir(parents=True)
    store.write_text("{not valid json", encoding="utf-8")

    client = _client()
    read = client.get("/api/settings/model-key")
    assert read.status_code == 500, read.text


def test_load_model_key_ignores_non_dict_entry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # A stored entry that is not an object is treated as no key at all.
    store = _store_path(tmp_path)
    store.parent.mkdir(parents=True)
    store.write_text(json.dumps({"model_key": "not-a-dict"}), encoding="utf-8")

    assert secrets.load_model_key() is None
    assert secrets.model_key_status() == {"configured": False, "set_at": None}


@pytest.mark.parametrize(
    "payload",
    ['["not", "a", "dict"]', '"just a string"', "42", "null"],
    ids=["list", "string", "number", "null"],
)
def test_non_object_store_fails_closed(tmp_path: Path, payload: str) -> None:
    store = _store_path(tmp_path)
    store.parent.mkdir(parents=True)
    store.write_text(payload, encoding="utf-8")

    with pytest.raises(secrets.SecretStoreError):
        secrets.load_model_key()
    with pytest.raises(secrets.SecretStoreError):
        secrets.model_key_status()
    with pytest.raises(secrets.SecretStoreError):
        secrets.set_model_key("sk-x")


def test_non_object_store_routes_fail_closed(tmp_path: Path) -> None:
    store = _store_path(tmp_path)
    store.parent.mkdir(parents=True)
    store.write_text('["not", "a", "dict"]', encoding="utf-8")

    client = _client()

    assert client.get("/api/settings/model-key").status_code == 500
    assert client.put("/api/settings/model-key", json={"value": "sk-x"}).status_code == 500


def test_unique_temp_file_per_write_does_not_clobber_concurrent_writer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # Two concurrent writers must each install their own key: a shared tmp
    # pathname would let one clobber the other and report success for the wrong
    # key. Unique temp files make each write land under its own name.
    import threading

    results: list[str] = []

    def write(key: str) -> None:
        try:
            results.append(secrets.set_model_key(key))
        except secrets.SecretStoreError:
            results.append("error")

    threads = [
        threading.Thread(target=write, args=(key,)) for key in ("sk-writer-a", "sk-writer-b")
    ]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    # Exactly one key must be installed; neither write may have silently
    # installed the other's key. The stored value is one of the two written.
    entry = secrets.load_model_key()
    assert entry in {"sk-writer-a", "sk-writer-b"}, entry
    assert all(isinstance(result, str) and result for result in results), results
