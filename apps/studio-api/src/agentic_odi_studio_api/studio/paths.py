"""Resolve the per-install sidecar token and issue one on first run.

The implementation lives in ``agentic_odi_core.settings`` — the one place
every local process (Studio sidecar, MCP server, CLI) resolves, loads, and
issues the shared token — so the copies cannot drift apart again. This
module keeps the sidecar's facade names delegating to it.

The token lives in the user's profile directory so every local process
shares the same key for one install. It is issued lazily on first use and
reused thereafter, written with mode ``0o600`` inside a ``0o700``
directory; existing loose tokens are tightened on read, without being
rotated, so a previously issued token keeps working.
"""

from __future__ import annotations

from pathlib import Path

from agentic_odi_core.settings import (
    STUDIO_TOKEN_ENV,
    TOKEN_DIR_MODE,
    TOKEN_FILE_MODE,
    config_dir,
    issue_studio_token,
    load_studio_token,
    studio_token_path,
)

__all__ = [
    "TOKEN_DIR_MODE",
    "TOKEN_FILE_MODE",
    "TOKEN_PATH_ENV",
    "issue_token",
    "load_token",
    "profile_path",
    "token_path",
]

TOKEN_PATH_ENV = STUDIO_TOKEN_ENV  # nosec B105 - env var name, not a secret


def token_path() -> Path:
    """Return the path to the per-install sidecar token file."""
    return studio_token_path()


def profile_path(filename: str) -> Path:
    """A file in this install's profile directory.

    Resolved through ``agentic_odi_core.settings.config_dir`` so the
    ``XDG_CONFIG_HOME`` override and the ``~/.config/agentic-odi`` default are
    decided in one place rather than re-read from the environment here.
    """
    return config_dir() / filename


def load_token() -> str | None:
    """Return the stored token, or ``None`` when none has been issued yet."""
    return load_studio_token()


def issue_token() -> str:
    """Issue (or return) the per-install sidecar token."""
    return issue_studio_token()
