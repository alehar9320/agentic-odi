"""Tests for the MCP server's sidecar-token issuance and its file mode.

Mirrors ``apps/studio-api/tests/test_studio_paths.py`` for the studio-api
copy: this module is the other writer of the same per-install token file
(``~/.config/agentic-odi/studio-token``), so it must hold the same
``0600``/``0700`` convention.
"""

from __future__ import annotations

import os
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
    path.touch()  # the winner has created the file but not yet written it
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))
    real = os.urandom

    def slow(n: int) -> bytes:
        time.sleep(0.3)
        return real(n)

    monkeypatch.setattr(os, "urandom", slow)
    result: dict[str, str] = {}
    thread = threading.Thread(target=lambda: result.update(token=_studio_token()))
    thread.start()
    time.sleep(0.05)
    path.write_text("winner-token", encoding="utf-8")
    thread.join(timeout=5)

    assert result["token"] == "winner-token"
    assert path.read_text(encoding="utf-8") == "winner-token"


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
