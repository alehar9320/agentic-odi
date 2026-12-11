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

import logging
import os
import secrets
from pathlib import Path

log = logging.getLogger(__name__)

TOKEN_PATH_ENV = "AGENTIC_ODI_STUDIO_TOKEN"  # nosec B105 - env var name, not a secret
TOKEN_FILE_MODE = 0o600
TOKEN_DIR_MODE = 0o700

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


def studio_token_path() -> Path:
    """Return the path to the per-install sidecar token file."""
    env = os.getenv(TOKEN_PATH_ENV)
    if env:
        return Path(env)
    return Path.home() / ".config" / "agentic-odi" / "studio-token"


def _tighten_token_modes(path: Path) -> None:
    """Tighten the mode of a token file and its directory in place."""
    for target, mode in ((path, TOKEN_FILE_MODE), (path.parent, TOKEN_DIR_MODE)):
        try:
            os.chmod(target, mode)
        except OSError as exc:
            log.warning("Could not tighten permissions on %s (%s)", target, type(exc).__name__)


def load_studio_token() -> str | None:
    """Return the stored sidecar token, or ``None`` when none has been issued yet."""
    path = studio_token_path()
    if not path.is_file():
        return None
    token = path.read_text(encoding="utf-8").strip()
    if not token:
        return None
    _tighten_token_modes(path)
    return token


def issue_studio_token() -> str:
    """Issue (or return) the per-install sidecar token with 0600/0700 modes."""
    path = studio_token_path()
    if path.is_file():
        existing = path.read_text(encoding="utf-8").strip()
        if existing:
            _tighten_token_modes(path)
            return existing
    token = secrets.token_urlsafe(32)
    path.parent.mkdir(parents=True, exist_ok=True, mode=TOKEN_DIR_MODE)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, TOKEN_FILE_MODE)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(token)
    except BaseException:
        try:
            path.unlink()
        except OSError:
            pass
        log.warning("Failed to write the sidecar token file; removing the partial token.")
        raise
    _tighten_token_modes(path)
    return token
