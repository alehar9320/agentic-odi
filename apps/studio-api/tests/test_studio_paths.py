"""Tests for the per-install sidecar token file and its mode."""

from __future__ import annotations

import os
import secrets
import stat
import threading
import time
from pathlib import Path

import pytest
from agentic_odi_studio_api.studio.paths import (
    TOKEN_DIR_MODE,
    TOKEN_FILE_MODE,
    issue_token,
    load_token,
    token_path,
)


def _mode(path: Path) -> int:
    return stat.S_IMODE(os.stat(path).st_mode)


def test_issue_token_writes_a_0600_file_under_a_permissive_umask(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "studio-token"))
    # A permissive umask is what let the old code leave the token
    # world-readable on a shared machine.
    monkeypatch.setattr(os, "umask", lambda: 0o000)

    token = issue_token()

    path = tmp_path / "studio-token"
    assert path.is_file()
    assert path.read_text(encoding="utf-8") == token
    assert _mode(path) == TOKEN_FILE_MODE == 0o600
    assert _mode(path.parent) == TOKEN_DIR_MODE == 0o700


def test_issue_token_is_idempotent_and_keeps_the_existing_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "studio-token"))
    monkeypatch.setattr(os, "umask", lambda: 0o000)

    first = issue_token()
    second = issue_token()

    assert first == second


def test_issue_token_converges_on_a_concurrent_issuers_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "studio-token"
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))
    real = secrets.token_urlsafe

    def slow(_n: int) -> str:
        time.sleep(0.1)
        return real(_n)

    monkeypatch.setattr(secrets, "token_urlsafe", slow)
    barrier = threading.Barrier(2)
    results: list[str] = []

    def run() -> None:
        barrier.wait(timeout=5)
        results.append(issue_token())

    threads = [threading.Thread(target=run) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=5)

    assert len(results) == 2
    assert results[0] == results[1]
    assert path.read_text(encoding="utf-8") == results[0]


def test_issue_token_recovers_an_abandoned_empty_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "studio-token"
    path.touch()
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))

    token = issue_token()

    assert token
    assert path.read_text(encoding="utf-8") == token
    assert _mode(path) == TOKEN_FILE_MODE == 0o600


def test_load_token_tightens_a_loose_existing_token_without_rotating_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "studio-token"
    path.write_text("a-loose-token", encoding="utf-8")
    os.chmod(path, 0o644)
    os.chmod(tmp_path, 0o755)
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))

    token = load_token()

    assert token == "a-loose-token"
    assert _mode(path) == 0o600
    assert _mode(path.parent) == 0o700


def test_load_token_returns_none_when_no_token_has_been_issued(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "missing-token"))

    assert load_token() is None


def test_token_path_falls_back_to_the_profile_directory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("AGENTIC_ODI_STUDIO_TOKEN", raising=False)
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    assert token_path() == Path.home() / ".config" / "agentic-odi" / "studio-token"


def test_token_path_follows_xdg_config_home(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("AGENTIC_ODI_STUDIO_TOKEN", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))

    assert token_path() == tmp_path / "agentic-odi" / "studio-token"
