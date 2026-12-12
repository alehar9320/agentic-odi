"""Non-secret settings the sidecar owns.

The connection fields (``base_url``, ``model``, ``mcp_url``) live in one small
file in the install's profile directory, mode ``0600``. The provider key is
deliberately not here: ``studio/secrets.py`` owns it, the sidecar never returns
its value, and the SPA is told only whether one is set. Keeping the two apart
means a settings read can never leak a credential, and a settings write cannot
silently overwrite one. Both files sit in the directory ``profile_path``
resolves, so one install has one place for its configuration and the
``XDG_CONFIG_HOME`` override moves them together.
"""

from __future__ import annotations

import json
import os
import stat
import threading
from pathlib import Path
from typing import Any

from agentic_odi_core.errors import ConfigurationError

from agentic_odi_studio_api.studio.paths import profile_path

CONFIG_FIELDS = ("base_url", "model", "mcp_url")

SETTINGS_FILENAME = "studio.json"


def default_settings_path() -> Path:
    """The file the connection fields live in.

    ``AGENTIC_ODI_STUDIO_SETTINGS`` wins when it is set. Otherwise the file sits
    in the install's profile directory (``profile_path``), the same one the
    secret store resolves, so the key and the connection fields never end up in
    two different directories for one install.
    """
    configured = os.environ.get("AGENTIC_ODI_STUDIO_SETTINGS")
    if configured:
        return Path(configured)
    return profile_path(SETTINGS_FILENAME)


class StudioSettings:
    """The sidecar's own config file, holding no secret."""

    def __init__(self, path: str | Path | None = None) -> None:
        self.path = default_settings_path() if path is None else Path(path)
        self._lock = threading.RLock()
        self._values: dict[str, Any] = self._read()

    def _read(self) -> dict[str, Any]:
        try:
            raw = self.path.read_text(encoding="utf-8")
        except OSError:
            return {}
        if not raw.strip():
            return {}
        try:
            parsed = json.loads(raw)
        except (TypeError, ValueError) as exc:
            raise ConfigurationError(f"settings file {self.path} is not valid JSON: {exc}") from exc
        if not isinstance(parsed, dict):
            raise ConfigurationError(f"settings file {self.path} must contain a JSON object")
        return parsed

    def _write(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        temporary = self.path.with_suffix(self.path.suffix + ".tmp")
        temporary.write_text(json.dumps(self._values, indent=2), encoding="utf-8")
        os.chmod(temporary, stat.S_IRUSR | stat.S_IWUSR)
        temporary.replace(self.path)
        os.chmod(self.path, stat.S_IRUSR | stat.S_IWUSR)

    def update(self, values: dict[str, Any]) -> None:
        """Apply a partial update to the connection fields.

        ``api_key`` is accepted and ignored: the key belongs to the write-only
        secret store, and a settings edit must never move it here.
        """
        with self._lock:
            self._read()
            for field in CONFIG_FIELDS:
                if field in values:
                    self._values[field] = str(values.get(field) or "")
            self._write()

    def redacted(self) -> dict[str, Any]:
        with self._lock:
            return {
                **{field: str(self._values.get(field) or "") for field in CONFIG_FIELDS},
                "has_api_key": False,
                "masked": "",
            }


__all__ = [
    "CONFIG_FIELDS",
    "SETTINGS_FILENAME",
    "StudioSettings",
    "default_settings_path",
]
