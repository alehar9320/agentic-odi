"""One sidecar-token loader for every local process (#704)."""

from __future__ import annotations

import os
import secrets
import stat
import threading
import time
from pathlib import Path

import pytest
from agentic_odi_core.sidecar_token import (
    TOKEN_PATH_ENV,
    is_loopback_url,
    issue_sidecar_token,
    load_sidecar_token,
    sidecar_auth_headers,
    sidecar_token_path,
)


@pytest.fixture
def token_home(tmp_path, monkeypatch):
    path = tmp_path / "studio-token"
    monkeypatch.setenv(TOKEN_PATH_ENV, str(path))
    return path


def test_issue_then_load_round_trips_the_same_token(token_home) -> None:
    issued = issue_sidecar_token()
    assert issued
    assert load_sidecar_token() == issued
    assert issue_sidecar_token() == issued


def test_a_concurrent_issuer_converges_on_the_winners_token(token_home, monkeypatch) -> None:
    token_home.touch()  # the winner created the file but has not written it yet
    real = secrets.token_urlsafe

    def slow(_n: int) -> str:
        time.sleep(0.3)
        return real(_n)

    monkeypatch.setattr(secrets, "token_urlsafe", slow)
    result: dict[str, str] = {}
    thread = threading.Thread(target=lambda: result.update(token=issue_sidecar_token()))
    thread.start()
    time.sleep(0.05)
    token_home.write_text("winner-token", encoding="utf-8")
    thread.join(timeout=5)

    assert result["token"] == "winner-token"
    assert token_home.read_text(encoding="utf-8") == "winner-token"


def test_an_abandoned_empty_token_file_is_recovered(token_home) -> None:
    token_home.touch()

    token = issue_sidecar_token()

    assert token
    assert token_home.read_text(encoding="utf-8") == token
    assert stat.S_IMODE(token_home.stat().st_mode) == 0o600


def test_issued_token_file_is_owner_only(token_home) -> None:
    issue_sidecar_token()
    assert stat.S_IMODE(token_home.stat().st_mode) == 0o600
    assert stat.S_IMODE(token_home.parent.stat().st_mode) == 0o700


def test_load_returns_none_when_nothing_was_issued(token_home) -> None:
    assert load_sidecar_token() is None


def test_token_path_honours_the_env_override(token_home) -> None:
    assert sidecar_token_path() == token_home


@pytest.mark.parametrize(
    "url",
    [
        "http://localhost:8000/mcp",
        "http://api.localhost/mcp",
        "http://127.0.0.1:8000/mcp",
        "http://127.1/mcp",
        "http://[::1]:8000/mcp",
        "http://localhost./mcp",
    ],
)
def test_loopback_spellings_are_local(url: str) -> None:
    assert is_loopback_url(url) is True


@pytest.mark.parametrize(
    "url",
    [
        "https://example.com/mcp",
        "http://192.168.1.20:8000/mcp",
        "not a url",
        "",
    ],
)
def test_remote_spellings_are_not_local(url: str) -> None:
    assert is_loopback_url(url) is False


def test_auth_headers_only_go_to_loopback_carriers(token_home) -> None:
    token = issue_sidecar_token()
    assert sidecar_auth_headers("http://127.0.0.1:8000/mcp") == {"Authorization": f"Bearer {token}"}
    assert sidecar_auth_headers("https://example.com/mcp") is None


def test_auth_headers_absent_without_a_token(token_home) -> None:
    assert sidecar_auth_headers("http://127.0.0.1:8000/mcp") is None


def test_auth_headers_absent_when_the_token_cannot_be_read(token_home, monkeypatch) -> None:
    """An unreadable token file degrades to an anonymous call, never a crash."""
    token_home.write_text("unreadable-token\n", encoding="utf-8")
    real_read_text = Path.read_text

    def refuse(self: Path, *args, **kwargs):
        if self == token_home:
            raise PermissionError("denied")
        return real_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", refuse)

    assert sidecar_auth_headers("http://127.0.0.1:8000/mcp") is None


def test_existing_loose_token_is_tightened_not_rotated(token_home) -> None:
    token_home.parent.mkdir(parents=True, exist_ok=True)
    token_home.write_text("kept-token\n", encoding="utf-8")
    os.chmod(token_home, 0o644)

    assert load_sidecar_token() == "kept-token"
    assert stat.S_IMODE(token_home.stat().st_mode) == 0o600


def test_auth_headers_absent_when_the_token_is_undecodable(token_home) -> None:
    """Invalid UTF-8 bytes in the token file degrade to anonymous calls everywhere."""
    token_home.write_bytes(b"\xff\xfe\x00\x80")

    assert sidecar_auth_headers("http://127.0.0.1:8000/mcp") is None
    assert sidecar_auth_headers("https://example.com/mcp") is None


def test_read_only_token_helpers_preserve_existing_permissions(tmp_path, monkeypatch) -> None:
    token_dir = tmp_path / "profile"
    token_dir.mkdir(mode=0o750)
    os.chmod(token_dir, 0o750)
    token_file = token_dir / "studio-token"
    token_file.write_text("kept-token\n", encoding="utf-8")
    os.chmod(token_file, 0o640)
    monkeypatch.setenv(TOKEN_PATH_ENV, str(token_file))

    assert load_sidecar_token(repair_permissions=False) == "kept-token"
    assert sidecar_auth_headers("http://127.0.0.1:8100/api/config", repair_permissions=False) == {
        "Authorization": "Bearer kept-token"
    }
    assert stat.S_IMODE(token_dir.stat().st_mode) == 0o750
    assert stat.S_IMODE(token_file.stat().st_mode) == 0o640
