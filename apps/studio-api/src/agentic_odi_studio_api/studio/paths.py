"""Resolve the per-install sidecar token and issue one on first run.

The token itself lives in ``agentic_odi_core.sidecar_token`` (#704): one
loader for the sidecar, the MCP server, and the CLI, so a token issued
by any of them is the token all of them expect. This module keeps the
sidecar's historical names as delegations.
"""

from __future__ import annotations

from pathlib import Path

from agentic_odi_core.settings import config_dir
from agentic_odi_core.sidecar_token import (
    TOKEN_DIR_MODE,
    TOKEN_FILE_MODE,
    TOKEN_PATH_ENV,
    issue_sidecar_token,
    load_sidecar_token,
    sidecar_token_path,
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


def token_path() -> Path:
    """Return the path to the per-install sidecar token file."""
    return sidecar_token_path()


def profile_path(filename: str) -> Path:
    """A file in this install's profile directory.

    Resolved through ``agentic_odi_core.settings.config_dir`` so the
    ``XDG_CONFIG_HOME`` override and the ``~/.config/agentic-odi`` default are
    decided in one place rather than re-read from the environment here.
    """
    return config_dir() / filename


def load_token() -> str | None:
    """Return the stored token, or ``None`` when none has been issued yet."""
    return load_sidecar_token()


def issue_token() -> str:
    """Issue (or return) the per-install sidecar token."""
    return issue_sidecar_token()
