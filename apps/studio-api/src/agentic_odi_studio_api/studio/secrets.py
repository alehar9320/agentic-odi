"""Write-only storage for the model key.

The key leaves the browser's ``localStorage`` for a file the sidecar owns, so
any script running in the page can no longer read it. The read path here
returns only *whether* a key is set and *when* -- never the value.

The store is a single JSON file in the user's profile directory, written with
``0600`` and its directory with ``0700``. A store that cannot be written fails
closed: the caller sees an error rather than a silently dropped key.
"""

from __future__ import annotations

import json
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from agentic_odi_core.settings import write_private_json

from agentic_odi_studio_api.studio.paths import profile_path

SECRETS_FILENAME = "studio-secrets.json"

MODEL_KEY_NAME = "model_key"

_LOCK = threading.RLock()


class SecretStoreError(RuntimeError):
    """The secret store could not be read or written."""


def secrets_path() -> Path:
    """Return the path to the per-install secret store.

    The location is the profile directory ``paths.profile_path`` resolves, so
    this module reads no environment of its own; ``XDG_CONFIG_HOME`` moves it
    the same way it moves every other profile file.
    """
    return profile_path(SECRETS_FILENAME)


def _read() -> dict[str, Any]:
    path = secrets_path()
    if not path.is_file():
        return {}
    try:
        parsed = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:  # noqa: BLE001
        raise SecretStoreError("The secret store could not be read.") from exc
    if not isinstance(parsed, dict):
        raise SecretStoreError("The secret store could not be read.")
    return parsed


def _write(payload: dict[str, Any]) -> None:
    path = secrets_path()
    try:
        # Core's one owner-only atomic writer: unique temp file per write (two
        # writers sharing one tmp pathname could install the wrong key and
        # report success for it), fsync, 0600, then replace. A failure removes
        # the temp, so a partial write can never be mistaken for the store.
        write_private_json(path, payload)
    except OSError as exc:
        raise SecretStoreError("The secret store is not writable.") from exc


def set_model_key(value: str) -> str:
    """Store the model key and return the ISO timestamp it was set at."""
    set_at = datetime.now(timezone.utc).isoformat()
    with _LOCK:
        payload = _read()
        payload[MODEL_KEY_NAME] = {"value": value, "set_at": set_at}
        _write(payload)
    return set_at


def load_model_key() -> str | None:
    """Return the stored model key, or ``None`` when none is set."""
    with _LOCK:
        entry = _read().get(MODEL_KEY_NAME)
    if not isinstance(entry, dict):
        return None
    value = entry.get("value")
    return value if isinstance(value, str) and value else None


def model_key_status() -> dict[str, Any]:
    """Whether a model key is set, and when -- never the value."""
    with _LOCK:
        entry = _read().get(MODEL_KEY_NAME)
    if not isinstance(entry, dict) or not entry.get("value"):
        return {"configured": False, "set_at": None}
    set_at = entry.get("set_at")
    return {"configured": True, "set_at": set_at if isinstance(set_at, str) else None}


PROVIDER_KEYS_NAME = "provider_keys"


def set_provider_key(provider_id: str, value: str, *, origin: str | None = None) -> str:
    """Store a per-provider API key and return the ISO timestamp it was set at."""
    set_at = datetime.now(timezone.utc).isoformat()
    with _LOCK:
        payload = _read()
        providers = payload.get(PROVIDER_KEYS_NAME)
        if not isinstance(providers, dict):
            providers = {}
        entry: dict[str, Any] = {"value": value, "set_at": set_at}
        if origin is not None:
            entry["origin"] = origin
        providers[provider_id] = entry
        payload[PROVIDER_KEYS_NAME] = providers
        _write(payload)
    return set_at


def delete_provider_key(provider_id: str) -> bool:
    """Remove a stored per-provider API key. Returns True if one was removed."""
    with _LOCK:
        payload = _read()
        providers = payload.get(PROVIDER_KEYS_NAME)
        removed = False
        if isinstance(providers, dict) and provider_id in providers:
            del providers[provider_id]
            payload[PROVIDER_KEYS_NAME] = providers
            removed = True
        if provider_id == "custom" and MODEL_KEY_NAME in payload:
            del payload[MODEL_KEY_NAME]
            removed = True
        if not removed:
            return False
        _write(payload)
        return True


def load_custom_provider_entry() -> tuple[str | None, str | None]:
    """Return ``(value, origin)`` for the explicit custom provider key, if set."""
    with _LOCK:
        providers = _read().get(PROVIDER_KEYS_NAME)
    if isinstance(providers, dict):
        entry = providers.get("custom")
        if isinstance(entry, dict):
            value = entry.get("value")
            origin = entry.get("origin")
            if isinstance(value, str) and value:
                return value, origin if isinstance(origin, str) else None
    return None, None


def load_provider_key(
    provider_id: str,
    *,
    expected_origin: str | None = None,
    configured_origin: str | None = None,
) -> str | None:
    """Return the stored key for ``provider_id``, or ``None`` when unset or origin-mismatched."""
    with _LOCK:
        payload = _read()
    providers = payload.get(PROVIDER_KEYS_NAME)
    if isinstance(providers, dict):
        entry = providers.get(provider_id)
        if isinstance(entry, dict):
            value = entry.get("value")
            if isinstance(value, str) and value:
                if provider_id == "custom" and expected_origin is not None:
                    stored_origin = entry.get("origin")
                    if not isinstance(stored_origin, str) or stored_origin != expected_origin:
                        return None
                return value
    if provider_id == "custom":
        if (
            expected_origin is not None
            and configured_origin is not None
            and expected_origin != configured_origin
        ):
            return None
        legacy = payload.get(MODEL_KEY_NAME)
        if isinstance(legacy, dict):
            val = legacy.get("value")
            return val if isinstance(val, str) and val else None
    return None


def provider_keys_status(provider_ids: list[str] | tuple[str, ...]) -> dict[str, dict[str, Any]]:
    """Return ``{provider_id: {configured, set_at}}`` -- never any key value."""
    with _LOCK:
        payload = _read()
    providers = payload.get(PROVIDER_KEYS_NAME)
    providers_map = providers if isinstance(providers, dict) else {}
    out: dict[str, dict[str, Any]] = {}
    for pid in provider_ids:
        entry = providers_map.get(pid)
        if isinstance(entry, dict) and entry.get("value"):
            set_at = entry.get("set_at")
            out[pid] = {
                "configured": True,
                "set_at": set_at if isinstance(set_at, str) else None,
            }
        elif pid == "custom":
            legacy = payload.get(MODEL_KEY_NAME)
            if isinstance(legacy, dict) and legacy.get("value"):
                set_at = legacy.get("set_at")
                out[pid] = {
                    "configured": True,
                    "set_at": set_at if isinstance(set_at, str) else None,
                }
            else:
                out[pid] = {"configured": False, "set_at": None}
        else:
            out[pid] = {"configured": False, "set_at": None}
    return out
