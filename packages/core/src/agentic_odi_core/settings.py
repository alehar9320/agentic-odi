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

import json
import logging
import os
import sys
import tempfile
from collections.abc import Iterable, Mapping
from contextlib import suppress
from pathlib import Path
from typing import Any

from pydantic import BaseModel, ConfigDict, Field

from agentic_odi_core.errors import ConfigurationError

log = logging.getLogger(__name__)
_WINDOWS_MIGRATED_CONFIG_FILES = (
    "studio.json",
    "studio-secrets.json",
    "llm_profile.json",
    "baseline.json",
)

DEFAULT_MCP_TIMEOUT = 30.0
DEFAULT_MCP_KEEPALIVE = 15.0

#: How many signals may surface in one day before the rest are recorded as
#: ``suppressed``. ``0`` surfaces only ``urgent`` signals.
DEFAULT_SIGNAL_DAILY_CAP = 20

TIMEOUT_ENV = "AGENTIC_ODI_MCP_TIMEOUT"
KEEPALIVE_ENV = "AGENTIC_ODI_MCP_KEEPALIVE"
SIGNAL_BUDGET_ENV = "AGENTIC_ODI_SIGNAL_BUDGET"
API_KEY_ENV = "AGENTIC_ODI_API_KEY"
NO_UPDATE_ENV = "AGENTIC_ODI_NO_UPDATE"
DISABLE_SPA_ENV = "AGENTIC_ODI_DISABLE_SPA"
XDG_CONFIG_HOME_ENV = "XDG_CONFIG_HOME"
APPDATA_ENV = "APPDATA"

#: Installer-only knobs (read by ``scripts/install.sh``, which no Python
#: process imports): strict signature mode and the minisign binary path.
#: Declared here so the names have one documented home.
REQUIRE_SIGNATURE_ENV = "AGENTIC_ODI_REQUIRE_SIGNATURE"  # nosec B105 - env var name
MINISIGN_ENV = "AGENTIC_ODI_MINISIGN"  # nosec B105 - env var name, not a secret

_TRUE_SPELLINGS = frozenset({"1", "true", "yes", "on"})
_FALSE_SPELLINGS = frozenset({"0", "false", "no", "off"})
BOOLEAN_FORM = "use 1/true/yes/on or 0/false/no/off"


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


def non_negative_int(name: str, default: int) -> int:
    """Read ``name`` as a whole number zero or greater, or fall back to ``default``."""
    raw = _raw(name)
    if raw is None:
        return default
    try:
        value = int(raw)
    except ValueError:
        raise ConfigurationError(
            f"{name}={raw!r} is not a whole number; use a count, for example {name}={default}"
        ) from None
    if value < 0:
        raise ConfigurationError(
            f"{name}={raw!r} must be zero or greater; use a count, for example {name}={default}"
        )
    return value


def boolean(name: str, default: bool) -> bool:
    """Read ``name`` as a strict boolean, or fall back to ``default``.

    A bare ``0`` means false. Previously a consumer read the raw string, so
    ``AGENTIC_ODI_NO_UPDATE=0`` was truthy and switched the feature *off* — the
    opposite of what the value says.
    """
    raw = _raw(name)
    if raw is None:
        return default
    lowered = raw.lower()
    if lowered in _TRUE_SPELLINGS:
        return True
    if lowered in _FALSE_SPELLINGS:
        return False
    raise ConfigurationError(f"{name}={raw!r} is not a boolean; {BOOLEAN_FORM}")


def no_update() -> bool:
    """Whether automatic update checks are switched off."""
    return boolean(NO_UPDATE_ENV, False)


def disable_spa() -> bool:
    """Whether the Studio API should stop serving the built Studio UI."""
    return boolean(DISABLE_SPA_ENV, False)


def relocate_private_file(source: Path, target: Path) -> bool:
    """Relocate ``source`` to ``target`` atomically, owner-only, without overwriting.

    Reads the resolved target of ``source`` (so a relative symlink does not
    dangle after moving to another directory), writes it into an owner-only
    (``0o600``) temporary file inside ``target.parent``, fsyncs, and installs it
    into ``target`` without replacing an existing file. ``source`` is unlinked
    only after ``target`` is safely in place, and any temporary file is cleaned
    up on error so no partial or world-readable copy is ever left behind.
    """
    if not source.is_file() or target.exists() or target.is_symlink():
        return False
    resolved = source.resolve(strict=True)
    data = resolved.read_bytes()
    target.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with suppress(OSError):
        os.chmod(target.parent, 0o700)
    fd, tmp_name = tempfile.mkstemp(dir=target.parent, prefix=target.name + ".", suffix=".tmp")
    tmp_path = Path(tmp_name)
    installed = False
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(data)
            handle.flush()
            os.fsync(handle.fileno())
        with suppress(OSError):
            os.chmod(tmp_path, 0o600)
        try:
            os.link(tmp_path, target)
            installed = True
            with suppress(OSError):
                tmp_path.unlink()
        except FileExistsError:
            return False
        except OSError:
            if target.exists() or target.is_symlink():
                return False
            os.replace(tmp_path, target)
            installed = True
    finally:
        if not installed:
            with suppress(OSError):
                tmp_path.unlink()
    source.unlink()
    return True


def _migrate_windows_legacy_config_dir(current: Path) -> None:
    """Preserve Windows configs written under XDG_CONFIG_HOME or ~/.config/agentic-odi."""
    candidates: list[Path] = []
    xdg = _raw(XDG_CONFIG_HOME_ENV)
    if xdg:
        candidates.append(Path(xdg) / "agentic-odi")
    candidates.append(Path.home() / ".config" / "agentic-odi")
    seen: set[Path] = {current}
    for legacy in candidates:
        if legacy in seen:
            continue
        seen.add(legacy)
        for name in _WINDOWS_MIGRATED_CONFIG_FILES:
            source = legacy / name
            target = current / name
            if not source.is_file() or target.exists() or target.is_symlink():
                continue
            try:
                relocate_private_file(source, target)
            except OSError as exc:
                log.warning("could not migrate %s to %s: %s", source, target, exc)


def config_dir() -> Path:
    """Resolve the per-user config directory for ODI and Studio.

    One directory, resolved once, so a file one writer saves is the file every
    reader opens: the CLI profile, the core settings, and the Studio profile
    fallback all resolve through here.

    On Windows ``%APPDATA%\\agentic-odi`` is used, falling back to
    ``~/AppData/Roaming/agentic-odi``, preserving any existing config files
    written under the earlier ``XDG_CONFIG_HOME`` or ``~/.config/agentic-odi``
    location. On POSIX ``XDG_CONFIG_HOME`` wins when it is set, so a person can
    relocate the directory the way every other XDG-aware tool expects;
    otherwise the conventional ``~/.config/agentic-odi`` is used.
    """
    if sys.platform == "win32":
        app_data = _raw(APPDATA_ENV)
        current = (
            Path(app_data) / "agentic-odi"
            if app_data
            else Path.home() / "AppData" / "Roaming" / "agentic-odi"
        )
        _migrate_windows_legacy_config_dir(current)
        return current
    xdg = _raw(XDG_CONFIG_HOME_ENV)
    if xdg:
        return Path(xdg) / "agentic-odi"
    return Path.home() / ".config" / "agentic-odi"


def write_private_json(path: Path, payload: Mapping[str, Any]) -> None:
    """Write ``payload`` as JSON to ``path`` owner-only and atomically.

    The shared writer for credential-bearing config files (the LLM
    profile): a unique temp file in the destination directory, flushed
    and fsynced, chmodded ``0o600`` before being ``os.replace``d into
    place, with the temp removed on any failure — the secret store's
    pattern, centralized so every writer gets the same guarantees. The
    parent directory is tightened to ``0o700`` best-effort (including
    pre-existing looser directories, on POSIX).
    """
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with suppress(OSError):
        os.chmod(path.parent, 0o700)
    fd, tmp_name = tempfile.mkstemp(dir=path.parent, prefix=path.name + ".", suffix=".tmp")
    installed = False
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(payload, handle)
            handle.flush()
            os.fsync(handle.fileno())
        with suppress(OSError):
            os.chmod(tmp_name, 0o600)
        os.replace(tmp_name, path)
        installed = True
    finally:
        if not installed:
            with suppress(OSError):
                os.unlink(tmp_name)


def api_key() -> str | None:
    """The provider key the process would use, or ``None`` when it is unset."""
    return _raw(API_KEY_ENV)


def present_variable_names(prefix: str = "AGENTIC_ODI_") -> list[str]:
    """Every environment variable present with ``prefix``, sorted by name.

    A diagnostic may report *which* overrides are set; this returns names only,
    so a value can never be logged by accident.
    """
    return sorted(name for name in os.environ if name.startswith(prefix))


def missing_env_vars(names: Iterable[str]) -> list[str]:
    """Return environment variable names that are unset or empty.

    Only the names are returned, so secret values never leave the settings
    module.
    """
    return [name for name in names if not os.environ.get(name)]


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


class SignalBudgetSettings(BaseModel):
    """How many signals may surface in one day before the rest are suppressed.

    ``daily_cap`` is a count, so a malformed value (``20/day``, ``-1``) raises
    instead of silently restoring the default cap — the previous reader caught
    the parse error and nobody learned that the setting was ignored.
    """

    model_config = ConfigDict(populate_by_name=True, frozen=True)

    daily_cap: int = Field(default=DEFAULT_SIGNAL_DAILY_CAP, alias=SIGNAL_BUDGET_ENV, ge=0)

    @classmethod
    def from_env(cls) -> SignalBudgetSettings:
        """Build the settings from the environment, or raise on a bad value."""
        return cls(daily_cap=non_negative_int(SIGNAL_BUDGET_ENV, DEFAULT_SIGNAL_DAILY_CAP))
