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

from pathlib import Path

from agentic_odi_core.paths import (
    TOKEN_DIR_MODE,
    TOKEN_FILE_MODE,
    TOKEN_PATH_ENV,
    issue_studio_token,
    load_studio_token,
    studio_token_path,
)
from agentic_odi_core.settings import config_dir

__all__ = [
    "TOKEN_DIR_MODE",
    "TOKEN_FILE_MODE",
    "TOKEN_PATH_ENV",
    "issue_token",
    "load_token",
    "profile_path",
    "token_path",
]


def token_path() -> Path:
    """Return the path to the per-install sidecar token file."""
    return studio_token_path()


def profile_path(filename: str) -> Path:
    """A file in this install's profile directory."""
    return config_dir() / filename


def load_token() -> str | None:
    """Return the stored token, or ``None`` when none has been issued yet."""
    return load_studio_token()


def issue_token() -> str:
    """Issue (or return) the per-install sidecar token."""
    return issue_studio_token()
