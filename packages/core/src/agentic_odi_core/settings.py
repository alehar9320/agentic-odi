"""Validated process settings, read from the environment in exactly one place.

Every ``AGENTIC_ODI_*`` variable a process reads is declared here as a Pydantic
field whose ``alias`` is the variable name, and ``from_env()`` is the only entry
point. A value that cannot be parsed raises :class:`ConfigurationError` naming
the variable, the value, and the form it accepts — instead of silently becoming
the default, which is how ``AGENTIC_ODI_MCP_TIMEOUT=30s`` used to read as thirty
seconds with nobody told.

``os.environ`` is read here and nowhere else in ``packages/core``; a direct read
elsewhere is drift this module exists to prevent.
"""

from __future__ import annotations

import os
import secrets
import time
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field

from agentic_odi_core.errors import ConfigurationError

DEFAULT_MCP_TIMEOUT = 30.0
DEFAULT_MCP_KEEPALIVE = 15.0

TIMEOUT_ENV = "AGENTIC_ODI_MCP_TIMEOUT"
KEEPALIVE_ENV = "AGENTIC_ODI_MCP_KEEPALIVE"
API_KEY_ENV = "AGENTIC_ODI_API_KEY"
XDG_CONFIG_HOME_ENV = "XDG_CONFIG_HOME"


def _raw(name: str) -> str | None:
    """The variable's value with surrounding space trimmed, or ``None``.

    An unset variable and an empty one are the same thing: neither is a value,
    so both fall back to the default.
    """
    value = os.environ.get(name)
    if value is None:
        return None
    return value.strip() or None


def positive_float(name: str, default: float) -> float:
    """Read ``name`` as a number greater than zero, or fall back to ``default``."""
    raw = _raw(name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError:
        raise ConfigurationError(
            f"{name}={raw!r} is not a number; use a number of seconds, for example {name}=30"
        ) from None
    if value <= 0:
        raise ConfigurationError(
            f"{name}={raw!r} must be greater than zero; use a number of seconds, for example {name}=30"
        )
    return value


def non_negative_float_or_none(name: str, default: float) -> float | None:
    """Read ``name`` as a number of seconds; ``0`` means "disabled" (``None``)."""
    raw = _raw(name)
    if raw is None:
        return default
    try:
        value = float(raw)
    except ValueError:
        raise ConfigurationError(
            f"{name}={raw!r} is not a number; use a number of seconds, or 0 to disable it"
        ) from None
    if value < 0:
        raise ConfigurationError(
            f"{name}={raw!r} must be zero or greater; use a number of seconds, or 0 to disable it"
        )
    return value or None


def config_dir() -> Path:
    """Resolve the per-user config directory for ODI and Studio.

    ``XDG_CONFIG_HOME`` wins when it is set, so a person can relocate the
    directory the way every other XDG-aware tool expects; otherwise the
    conventional ``~/.config/agentic-odi`` is used.
    """
    xdg = _raw(XDG_CONFIG_HOME_ENV)
    if xdg:
        return Path(xdg) / "agentic-odi"
    return Path.home() / ".config" / "agentic-odi"


STUDIO_TOKEN_ENV = "AGENTIC_ODI_STUDIO_TOKEN"  # nosec B105 - env var name, not a secret

#: The token file is a bearer credential: owner-only file inside an
#: owner-only directory, regardless of the process umask.
TOKEN_FILE_MODE = 0o600
TOKEN_DIR_MODE = 0o700


def studio_token_path() -> Path:
    """Resolve the per-install studio token file.

    ``AGENTIC_ODI_STUDIO_TOKEN`` names the file directly when set; otherwise
    the token lives in :func:`config_dir` beside the rest of the profile, so
    an ``XDG_CONFIG_HOME`` relocation moves it with everything else.
    """
    env = _raw(STUDIO_TOKEN_ENV)
    return Path(env) if env else config_dir() / "studio-token"


def _tighten_studio_token(path: Path) -> None:
    """Tighten token file and directory in place; a refused chmod never raises."""
    for target, mode in ((path, TOKEN_FILE_MODE), (path.parent, TOKEN_DIR_MODE)):
        try:
            os.chmod(target, mode)
        except OSError:
            pass


def _read_studio_token(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def _await_studio_token(path: Path) -> str:
    """Poll for a concurrent issuer's write to land (~0.5s budget)."""
    for _ in range(50):
        token = _read_studio_token(path)
        if token:
            return token
        time.sleep(0.01)
    return ""


def load_studio_token() -> str | None:
    """The issued studio token, tightened on read, or ``None`` when absent/empty."""
    path = studio_token_path()
    token = _read_studio_token(path)
    if not token:
        return None
    _tighten_studio_token(path)
    return token


def issue_studio_token() -> str:
    """Issue (or return) the per-install studio token.

    Issuance is create-exclusive: exactly one concurrent first-launch
    process creates the file, and every other issuer converges on that
    winner's token instead of truncate-writing its own — the old
    check-then-truncate shape let two processes hold different tokens for
    one install (split-brain 401s) until restart. An empty file left by a
    crashed issuer is recovered by unlink-if-still-empty and retry;
    bounded attempts then fail loudly rather than diverging silently.
    """
    path = studio_token_path()
    for _attempt in range(3):
        existing = _read_studio_token(path)
        if existing:
            _tighten_studio_token(path)
            return existing
        token = secrets.token_urlsafe(32)
        path.parent.mkdir(parents=True, exist_ok=True)
        try:
            path.parent.chmod(TOKEN_DIR_MODE)
        except OSError:
            pass
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, TOKEN_FILE_MODE)
        except FileExistsError:
            winner = _await_studio_token(path)
            if winner:
                _tighten_studio_token(path)
                return winner
            try:
                if not _read_studio_token(path):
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
    raise RuntimeError("could not issue the studio token: issuers did not converge")


def api_key() -> str | None:
    """The provider key the process would use, or ``None`` when it is unset."""
    return _raw(API_KEY_ENV)


def present_variable_names(prefix: str = "AGENTIC_ODI_") -> list[str]:
    """Every environment variable present with ``prefix``, sorted by name.

    A diagnostic may report *which* overrides are set; this returns names only,
    so a value can never be logged by accident.
    """
    return sorted(name for name in os.environ if name.startswith(prefix))


class MCPConnectionSettings(BaseModel):
    """How long an MCP client waits, and how often it keeps a session alive.

    ``keepalive_interval`` is ``None`` when keepalive is disabled.
    """

    model_config = ConfigDict(populate_by_name=True, frozen=True)

    timeout: float = Field(default=DEFAULT_MCP_TIMEOUT, alias=TIMEOUT_ENV, gt=0)
    keepalive_interval: float | None = Field(
        default=DEFAULT_MCP_KEEPALIVE, alias=KEEPALIVE_ENV, ge=0
    )

    @classmethod
    def from_env(cls) -> MCPConnectionSettings:
        """Build the settings from the environment, or raise on a bad value."""
        return cls(
            timeout=positive_float(TIMEOUT_ENV, DEFAULT_MCP_TIMEOUT),
            keepalive_interval=non_negative_float_or_none(KEEPALIVE_ENV, DEFAULT_MCP_KEEPALIVE),
        )
