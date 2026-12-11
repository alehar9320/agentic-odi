"""The unified per-install token helper in core settings.

One implementation serves the sidecar, the MCP server, and the CLI: path
resolution (env override, then XDG-aware config dir), load-with-tighten,
and create-exclusive issuance that converges under concurrent first starts.
"""

from __future__ import annotations

import os
import secrets
import stat
import threading
import time
from pathlib import Path

import pytest
from agentic_odi_core.settings import (
    TOKEN_DIR_MODE,
    TOKEN_FILE_MODE,
    issue_studio_token,
    load_studio_token,
    studio_token_path,
)


def _mode(path: Path) -> int:
    return stat.S_IMODE(os.stat(path).st_mode)


def test_token_path_env_override_wins(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "custom"))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))

    assert studio_token_path() == tmp_path / "custom"


def test_token_path_honours_xdg_config_home(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("AGENTIC_ODI_STUDIO_TOKEN", raising=False)
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))

    assert studio_token_path() == tmp_path / "agentic-odi" / "studio-token"


def test_token_path_defaults_under_home(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.delenv("AGENTIC_ODI_STUDIO_TOKEN", raising=False)
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.setenv("HOME", str(tmp_path))

    assert studio_token_path() == tmp_path / ".config" / "agentic-odi" / "studio-token"


def test_load_returns_none_when_no_token_has_been_issued(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "missing-token"))

    assert load_studio_token() is None


def test_load_tightens_a_loose_existing_token_without_rotating_it(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path = tmp_path / "studio-token"
    path.write_text("a-loose-token", encoding="utf-8")
    os.chmod(path, 0o644)
    os.chmod(tmp_path, 0o755)
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))

    assert load_studio_token() == "a-loose-token"
    assert _mode(path) == TOKEN_FILE_MODE == 0o600
    assert _mode(path.parent) == TOKEN_DIR_MODE == 0o700


def test_load_survives_a_refused_chmod(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path = tmp_path / "studio-token"
    path.write_text("a-token", encoding="utf-8")
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))

    def refuse(*_args: object, **_kwargs: object) -> None:
        raise PermissionError("chmod refused")

    monkeypatch.setattr(os, "chmod", refuse)

    assert load_studio_token() == "a-token"


def test_issue_writes_a_0600_file_under_a_permissive_umask(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "studio-token"))
    monkeypatch.setattr(os, "umask", lambda: 0o000)

    token = issue_studio_token()

    path = tmp_path / "studio-token"
    assert path.is_file()
    assert path.read_text(encoding="utf-8") == token
    assert _mode(path) == TOKEN_FILE_MODE == 0o600
    assert _mode(path.parent) == TOKEN_DIR_MODE == 0o700


def test_issue_is_idempotent_and_keeps_the_existing_token(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "studio-token"))

    assert issue_studio_token() == issue_studio_token()


def test_issue_converges_on_a_concurrent_issuers_token(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path = tmp_path / "studio-token"
    path.touch()  # the winner has created the file but not yet written it
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))
    real = secrets.token_urlsafe

    def slow(_n: int) -> str:
        time.sleep(0.3)
        return real(_n)

    monkeypatch.setattr(secrets, "token_urlsafe", slow)
    result: dict[str, str] = {}
    thread = threading.Thread(target=lambda: result.update(token=issue_studio_token()))
    thread.start()
    time.sleep(0.05)
    path.write_text("winner-token", encoding="utf-8")
    thread.join(timeout=5)

    assert result["token"] == "winner-token"
    assert path.read_text(encoding="utf-8") == "winner-token"


def test_issue_recovers_an_abandoned_empty_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    path = tmp_path / "studio-token"
    path.touch()
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(path))

    token = issue_studio_token()

    assert token
    assert path.read_text(encoding="utf-8") == token
    assert _mode(path) == TOKEN_FILE_MODE == 0o600


@pytest.mark.skipif(os.name != "posix", reason="POSIX file modes only")
def test_modes_are_owner_only() -> None:
    assert TOKEN_FILE_MODE == 0o600
    assert TOKEN_DIR_MODE == 0o700
