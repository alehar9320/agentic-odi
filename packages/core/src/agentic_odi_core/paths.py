"""Canonical path resolution for the ODI and Studio databases.

The CLI, the Studio sidecar, and the recovery helpers all need to agree on
where the two local SQLite files live. Keeping the resolution here — and not
reconstructing it in each caller — means a person who sets an environment
variable sees the same path everywhere, and a future move of the data
directory is a one-line change instead of three.

Nothing in this module opens a file or creates a directory: it only resolves
the path the *current configuration* points at, whether or not the file exists.
"""

from __future__ import annotations

import os
from pathlib import Path

from agentic_odi_core.settings import config_dir

#: Directory ODI data files live under, relative to the user's home.
DEFAULT_DATA_DIR_NAME = ".agentic-odi"

#: Default filename for the ODI store.
DEFAULT_ODI_DB_NAME = "odi.db"

#: Default filename for the Studio memory store.
DEFAULT_STUDIO_DB_NAME = "studio.db"

#: Environment variable that overrides the ODI database path.
ODI_DB_ENV = "AGENTIC_ODI_DB"

#: Environment variable that overrides the Studio database path.
STUDIO_DB_ENV = "AGENTIC_ODI_STUDIO_DB"

#: Environment variable that overrides the sidecar token file (#704).
STUDIO_TOKEN_ENV = "AGENTIC_ODI_STUDIO_TOKEN"  # nosec B105 - env var name, not a secret

#: Default filename for the per-install sidecar token.
STUDIO_TOKEN_NAME = "studio-token"  # nosec B105 - file name, not a secret


def default_data_dir() -> Path:
    """Resolve the directory ODI data files live under."""
    return Path(os.path.expanduser("~")) / DEFAULT_DATA_DIR_NAME


def _configured_path(env_name: str) -> Path | None:
    """The env-configured path, trimmed and ``~``-expanded, or ``None``.

    Blank-after-strip is unset (``settings._raw`` semantics), so a
    whitespace-only placeholder falls through to the default instead of
    becoming a literal spaces-named file; a quoted ``~/...`` value (from
    ``.env``/systemd/GUI configs with no shell expansion) resolves
    home-absolute instead of a per-cwd relative literal.
    """
    configured = (os.environ.get(env_name) or "").strip()
    if not configured:
        return None
    return Path(configured).expanduser()


def default_odi_db_path() -> Path:
    """Resolve the default path for the ODI database.

    Resolution order:

    1. ``AGENTIC_ODI_DB`` environment variable
    2. ``~/.agentic-odi/odi.db``
    """
    configured = _configured_path(ODI_DB_ENV)
    if configured is not None:
        return configured
    return default_data_dir() / DEFAULT_ODI_DB_NAME


def default_studio_db_path() -> Path:
    """Resolve the default path for the Studio memory database.

    Resolution order:

    1. ``AGENTIC_ODI_STUDIO_DB`` environment variable
    2. ``~/.agentic-odi/studio.db``
    """
    configured = _configured_path(STUDIO_DB_ENV)
    if configured is not None:
        return configured
    return default_data_dir() / DEFAULT_STUDIO_DB_NAME


def sidecar_token_path() -> Path:
    """Resolve the per-install sidecar token file (#704).

    Resolution order:

    1. ``AGENTIC_ODI_STUDIO_TOKEN`` environment variable
    2. ``studio-token`` inside :func:`agentic_odi_core.settings.config_dir`,
       so ``XDG_CONFIG_HOME`` moves the token with the rest of the profile;
       without it this is the historical ``~/.config/agentic-odi/studio-token``
    """
    configured = _configured_path(STUDIO_TOKEN_ENV)
    if configured is not None:
        return configured
    return config_dir() / STUDIO_TOKEN_NAME
