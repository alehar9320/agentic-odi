"""Resolve the per-install sidecar token and issue one on first run.

The token lives in the user's profile directory so every local process
(Studio sidecar, MCP server, browser client) shares the same key for one
install. It is issued lazily on first use and reused thereafter.

The token file is written with mode ``0o600`` and its directory with
``0o700`` so a shared machine cannot read the bearer capability that gates
the sidecar. Existing loose tokens are tightened on read, without being
rotated, so a previously issued token keeps working.
"""

from __future__ import annotations

import os
import secrets
import time
from pathlib import Path

from agentic_odi_core.settings import config_dir

TOKEN_PATH_ENV = "AGENTIC_ODI_STUDIO_TOKEN"  # nosec B105 - env var name, not a secret

# The token is a bearer capability, not a config value: it must not be
# readable by other users on a shared machine.
TOKEN_FILE_MODE = 0o600
TOKEN_DIR_MODE = 0o700


def token_path() -> Path:
    """Return the path to the per-install sidecar token file."""
    env = os.getenv(TOKEN_PATH_ENV)
    if env:
        return Path(env)
    return Path.home() / ".config" / "agentic-odi" / "studio-token"


def profile_path(filename: str) -> Path:
    """A file in this install's profile directory.

    Resolved through ``agentic_odi_core.settings.config_dir`` so the
    ``XDG_CONFIG_HOME`` override and the ``~/.config/agentic-odi`` default are
    decided in one place rather than re-read from the environment here.
    """
    return config_dir() / filename


def _tighten(path: Path) -> None:
    """Tighten the mode of a token file and its directory in place.

    Existing loose tokens are repaired without being rotated, so a token
    issued before this fix keeps working.
    """
    path.chmod(TOKEN_FILE_MODE)
    path.parent.chmod(TOKEN_DIR_MODE)


def load_token() -> str | None:
    """Return the stored token, or ``None`` when none has been issued yet."""
    path = token_path()
    if not path.is_file():
        return None
    token = path.read_text(encoding="utf-8").strip()
    if not token:
        return None
    _tighten(path)
    return token


def _read_token(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def _await_token(path: Path) -> str:
    """Poll for a concurrent issuer's write to land (~0.5s budget)."""
    for _ in range(50):
        token = _read_token(path)
        if token:
            return token
        time.sleep(0.01)
    return ""


def issue_token() -> str:
    """Issue (or return) the per-install sidecar token.

    Issuance is create-exclusive: exactly one concurrent first-launch
    process creates the file, and every other issuer converges on that
    winner's token instead of truncate-writing its own — the check-then-
    truncate shape let two processes hold different tokens for one install
    (split-brain 401s) until restart. An empty file left by a crashed
    issuer is recovered by unlink-if-still-empty and retry.
    """
    path = token_path()
    for _attempt in range(3):
        existing = _read_token(path)
        if existing:
            _tighten(path)
            return existing
        token = secrets.token_urlsafe(32)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.parent.chmod(TOKEN_DIR_MODE)
        # Create with an explicit mode rather than relying on the process
        # umask, so the token is never world- or group-readable even briefly.
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, TOKEN_FILE_MODE)
        except FileExistsError:
            winner = _await_token(path)
            if winner:
                try:
                    _tighten(path)
                except OSError:
                    pass
                return winner
            try:
                if not _read_token(path):
                    path.unlink()
            except OSError:
                pass
            continue
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                handle.write(token)
        except BaseException:
            try:
                path.unlink()
            except OSError:
                pass
            raise
        return token
    raise RuntimeError("could not issue the sidecar token: issuers did not converge")
