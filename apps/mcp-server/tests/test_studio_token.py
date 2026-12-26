"""Tests for the MCP server's sidecar-token issuance and its file mode.

Mirrors ``apps/studio-api/tests/test_studio_paths.py`` for the studio-api
copy: this module is the other writer of the same per-install token file
(``~/.config/agentic-odi/studio-token``), so it must hold the same
``0600``/``0700`` convention.
"""

from __future__ import annotations

import os
import secrets
import stat
import threading
import time
from pathlib import Path

import pytest
from agentic_odi_mcp_server.mcp_server import _studio_token

pytestmark = pytest.mark.skipif(os.name != "posix", reason="POSIX file modes only")


def _mode(path: Path) -> int:
    return stat.S_IMODE(os.stat(path).st_mode)


def test_a_new_token_is_owner_only_under_a_permissive_umask(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "studio-token"))
    # A permissive umask is what let the old write_text leave the token
    # world-readable on a shared machine.
    monkeypatch.setattr(os, "umask", lambda: 0o000)

    token = _studio_token()

    path = tmp_path / "studio-token"
    assert path.is_file()
    assert path.read_text(encoding="utf-8") == token
    assert _mode(path) == 0o600
    assert _mode(path.parent) == 0o700


def test_a_loose_existing_token_is_tightened_without_rotating(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "studio-token"
    path.write_text("a-loose-token", encoding="utf-8")
    os.chmod(path, 0o644)
    os.chmod(tmp_path, 0o755)
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))

    token = _studio_token()

    assert token == "a-loose-token"
    assert _mode(path) == 0o600
    assert _mode(path.parent) == 0o700


def test_issuing_twice_keeps_the_same_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "studio-token"))

    assert _studio_token() == _studio_token()


def test_studio_token_converges_on_a_concurrent_issuers_token(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "studio-token"
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))
    real = secrets.token_urlsafe

    def slow(n: int) -> str:
        time.sleep(0.1)
        return real(n)

    monkeypatch.setattr(secrets, "token_urlsafe", slow)
    barrier = threading.Barrier(2)
    results: list[str] = []

    def run() -> None:
        barrier.wait(timeout=5)
        results.append(_studio_token())

    threads = [threading.Thread(target=run) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=5)

    assert len(results) == 2
    assert results[0] == results[1]
    assert path.read_text(encoding="utf-8") == results[0]


def test_studio_token_recovers_an_abandoned_empty_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = tmp_path / "studio-token"
    path.touch()
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))

    token = _studio_token()

    assert token
    assert path.read_text(encoding="utf-8") == token
    assert _mode(path) == 0o600


def test_a_refused_chmod_does_not_raise(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "studio-token"))

    def refuse(*args: object, **kwargs: object) -> None:
        raise PermissionError("chmod refused")

    monkeypatch.setattr(os, "chmod", refuse)

    token = _studio_token()

    assert token
    assert (tmp_path / "studio-token").read_text(encoding="utf-8") == token
