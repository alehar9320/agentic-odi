"""Path resolution utilities for the agentic-odi CLI."""

from __future__ import annotations

import logging
import os
import sys
from pathlib import Path

log = logging.getLogger(__name__)


def install_root() -> Path:
    """Resolve the installation root directory.

    Resolution order:
    1. AGENTIC_ODI_INSTALL_DIR env var
    2. XDG_DATA_HOME/agentic-odi (POSIX) or %LOCALAPPDATA%\\agentic-odi (Windows)
    3. ~/.local/share/agentic-odi (POSIX fallback)
    """
    env_install = os.environ.get("AGENTIC_ODI_INSTALL_DIR")
    if env_install:
        return Path(env_install).resolve()

    if sys.platform == "win32":
        local_app_data = os.environ.get("LOCALAPPDATA")
        if local_app_data:
            return Path(local_app_data) / "agentic-odi"
        return Path.home() / "AppData" / "Local" / "agentic-odi"

    xdg_data_home = os.environ.get("XDG_DATA_HOME")
    if xdg_data_home:
        return Path(xdg_data_home) / "agentic-odi"

    return Path.home() / ".local" / "share" / "agentic-odi"


def bin_dir() -> Path:
    """Resolve the binary directory.

    Resolution order:
    1. XDG_BIN_HOME (POSIX) or install_root()/bin (Windows)
    2. ~/.local/bin (POSIX fallback)
    """
    if sys.platform == "win32":
        return install_root() / "bin"

    xdg_bin_home = os.environ.get("XDG_BIN_HOME")
    if xdg_bin_home:
        return Path(xdg_bin_home)

    return Path.home() / ".local" / "bin"


def xdg_config_home() -> str | None:
    """The ``XDG_CONFIG_HOME`` value, or ``None`` when it is unset.

    Centralised here so other modules do not read ``os.environ`` directly;
    this module is already on the settings-registry migration allowlist.
    """
    return os.environ.get("XDG_CONFIG_HOME")


def config_dir() -> Path:
    """Resolve the configuration directory.

    Resolution order:
    1. XDG_CONFIG_HOME/agentic-odi (POSIX)
    2. ~/.config/agentic-odi (POSIX fallback)
    3. %APPDATA%\\agentic-odi (Windows)
    """
    if sys.platform == "win32":
        app_data = os.environ.get("APPDATA")
        if app_data:
            return Path(app_data) / "agentic-odi"
        return Path.home() / "AppData" / "Roaming" / "agentic-odi"

    xdg_value = xdg_config_home()
    if xdg_value:
        return Path(xdg_value) / "agentic-odi"

    return Path.home() / ".config" / "agentic-odi"


def cache_dir() -> Path:
    """Resolve the cache directory.

    Resolution order:
    1. XDG_CACHE_HOME/agentic-odi (POSIX)
    2. ~/.cache/agentic-odi (POSIX fallback)
    """
    xdg_cache_home = os.environ.get("XDG_CACHE_HOME")
    if xdg_cache_home:
        return Path(xdg_cache_home) / "agentic-odi"

    return Path.home() / ".cache" / "agentic-odi"


def repo_root_override() -> Path | None:
    """Resolve the repository root named by ``AGENTIC_ODI_REPO_ROOT``.

    Returns the path the variable names, without checking that it exists, so a
    caller can tell "unset" (walk up for the workspace) from "set to a path that
    is not there" (report it and stop guessing).
    """
    override = os.environ.get("AGENTIC_ODI_REPO_ROOT")
    if not override:
        return None
    return Path(override).expanduser()


def versions_dir() -> Path:
    """Resolve the versions directory where installed versions are stored."""
    return install_root() / "versions"


def current_link() -> Path:
    """Resolve the 'current' symlink path."""
    return install_root() / "current"


def state_file() -> Path:
    """Resolve the update state file path."""
    return install_root() / "update.json"


def is_frozen() -> bool:
    """Check if the application is running in a frozen/packaged state."""
    return bool(getattr(sys, "frozen", False))


def is_writable_dir(p: Path) -> bool:
    """Check if the given path is a writable directory."""
    try:
        return p.is_dir() and os.access(p, os.W_OK)
    except Exception as exc:  # noqa: BLE001 - an unreadable path is simply not writable
        log.warning("writability check failed (path=%s, error=%s)", p, type(exc).__name__)
        return False
