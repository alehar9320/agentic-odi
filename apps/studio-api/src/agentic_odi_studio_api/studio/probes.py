"""Connection probing and LLM health checks, ported from the Streamlit app."""

from __future__ import annotations

import asyncio
import hashlib
import json
import logging
import os
import socket
import threading
import time
from collections import OrderedDict
from collections.abc import Callable
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, NamedTuple
from urllib.parse import urlparse

from agentic_odi_core import settings
from openai import (
    APIConnectionError,
    APITimeoutError,
    AsyncOpenAI,
    AuthenticationError,
    NotFoundError,
    PermissionDeniedError,
    RateLimitError,
)

log = logging.getLogger(__name__)

DEFAULT_BASE_URL = "http://localhost:8001/v1"
DEFAULT_API_KEY = "local"
DEFAULT_MODEL = "local-tools-model"
DEFAULT_MCP_URL = "http://localhost:8000/mcp"

#: The profile file the CLI writes; the sidecar reads and updates the same one.
PROFILE_FILE_NAME = "llm_profile.json"

OFFLINE_MESSAGE = "LLM server offline (Local Studio Mode enabled)"

#: How long a probe result may be reused before it is considered stale.
_PROBE_TTL_SECONDS = 30.0

#: Ceiling on cached entries so opening many tabs / endpoints cannot grow the
#: map without bound. Stale entries are evicted on read; the map is trimmed to
#: this cap on write.
_PROBE_CACHE_CAP = 512

#: Generation counter incremented when settings that affect probes are saved.
#: Allows callers to detect that the cache was invalidated since their last read.
_CONFIG_GENERATION = 0

#: Key for the credential fingerprint in the cache key. It scopes the key to
#: this cache; it is not a secret, because the fingerprint only has to be stable
#: and distinct per credential, never reversible.
_CREDENTIAL_FINGERPRINT_KEY = b"agentic-odi-probe-cache"

#: Iteration count for the fingerprint. A credential is fed to this function, so
#: it uses a deliberately slow KDF rather than a plain digest: a fast hash of a
#: secret is trivially attackable offline, and static analysis rejects it
#: outright. One call costs a few tens of milliseconds, which is lost in the
#: noise next to the network probe it precedes.
_CREDENTIAL_FINGERPRINT_ITERATIONS = 100_000


def credential_fingerprint(api_key: str) -> str:
    """A stable, non-reversible identifier for a credential.

    The cache only needs two different credentials to land on different keys,
    so this derives an opaque token from the secret and never keeps the secret.
    """
    derived = hashlib.pbkdf2_hmac(
        "sha256",
        api_key.encode(),
        _CREDENTIAL_FINGERPRINT_KEY,
        _CREDENTIAL_FINGERPRINT_ITERATIONS,
    )
    return derived.hex()[:16]


class ProbeResult(NamedTuple):
    """The outcome of one probe, stamped when it was obtained.

    Only the boolean and the reason message a probe already returns are kept --
    never a credential or a response body.
    """

    healthy: bool
    message: str
    checked_at: str  # ISO 8601 UTC


#: (endpoint, model, credential fingerprint) -> (monotonic timestamp, ProbeResult). Keyed on
#: the endpoint, model, and a truncated hash of the API key -- never the
#: credential itself -- so a key rotation is a different entry even if an
#: invalidator is missed.
_PROBE_CACHE: OrderedDict[tuple[str, str, str], tuple[float, ProbeResult]] = OrderedDict()
_PROBE_CACHE_LOCK = threading.Lock()


def invalidate_probe_cache() -> None:
    """Drop every cached verdict after a settings change."""
    global _CONFIG_GENERATION
    with _PROBE_CACHE_LOCK:
        _PROBE_CACHE.clear()
        _CONFIG_GENERATION += 1


def _iso_utc(ts: float) -> str:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat()


def _evict_stale(now: float) -> None:
    """Drop cache entries older than the TTL."""
    stale = [key for key, (ts, _) in _PROBE_CACHE.items() if now - ts > _PROBE_TTL_SECONDS]
    for key in stale:
        _PROBE_CACHE.pop(key, None)


def _trim_to_cap() -> None:
    """Drop the oldest entries until the cache is within its cap."""
    while len(_PROBE_CACHE) > _PROBE_CACHE_CAP:
        _PROBE_CACHE.popitem(last=False)


def _profile_file() -> Path:
    """The LLM profile file the CLI writes, resolved through the shared settings."""
    return settings.config_dir() / PROFILE_FILE_NAME


def _load_profile_fallback() -> dict[str, Any]:
    """Read llm_profile.json directly without importing cli package."""
    profile_file = _profile_file()
    if not profile_file.exists():
        return {}
    try:
        with open(profile_file, encoding="utf-8") as f:
            return json.load(f)
    except Exception:  # noqa: BLE001
        return {}


def save_profile(updates: dict[str, str]) -> dict[str, Any]:
    """Merge ``updates`` into the stored profile and return the merged mapping.

    Empty values are skipped so a caller that omits a field does not blank it.
    The write goes to a sibling temp file and is renamed into place, so a reader
    never observes a half-written profile.
    """
    merged = {**_load_profile_fallback(), **{k: v for k, v in updates.items() if v}}
    profile_file = _profile_file()
    profile_file.parent.mkdir(parents=True, exist_ok=True)
    tmp = profile_file.with_name(profile_file.name + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(merged, f)
    os.replace(tmp, profile_file)
    return merged


def defaults() -> dict[str, str]:
    """Streamlit-compatible environment defaults (same variable names).

    Priority order: environment variable > persisted llm_profile.json > hardcoded constant.
    """
    profile = _load_profile_fallback()
    return {
        "base_url": os.getenv("AGENTIC_ODI_BASE_URL")
        or profile.get("base_url")
        or DEFAULT_BASE_URL,
        "api_key": os.getenv("AGENTIC_ODI_API_KEY") or profile.get("api_key") or DEFAULT_API_KEY,
        "model_name": os.getenv("AGENTIC_ODI_MODEL") or profile.get("model") or DEFAULT_MODEL,
        "mcp_url": os.getenv("AGENTIC_ODI_MCP_URL") or profile.get("mcp_url") or DEFAULT_MCP_URL,
    }


def is_endpoint_reachable(url: str, timeout: float = 0.3) -> bool:
    """Quick socket check to verify a port is open without hanging on HTTP reads.

    A URL without an http(s) scheme or a hostname is unreachable by
    definition: guessing localhost would probe a machine the caller never
    named, and malformed ports must fail soft, not crash the caller.
    """
    try:
        parsed = urlparse(url)
        scheme = parsed.scheme.lower()
        host = parsed.hostname
        if scheme not in ("http", "https") or not host:
            return False
        port = parsed.port or (443 if scheme == "https" else 80)
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except (OSError, ValueError):
        return False


_LOGGER = logging.getLogger(__name__)


def classify_llm_error(exc: Exception) -> tuple[str, str]:
    message = str(exc)
    if isinstance(exc, AuthenticationError):
        _LOGGER.debug("model auth rejected: %s", message)
        return "auth", "The model server rejected the key. Check it in Settings."
    if isinstance(exc, PermissionDeniedError):
        _LOGGER.debug("model permission denied: %s", message)
        return "forbidden", "The key is valid but not allowed to use this model."
    if isinstance(exc, NotFoundError):
        _LOGGER.debug("model not found: %s", message)
        return "model_not_found", "The model server does not have that model. Pick another."
    if isinstance(exc, RateLimitError):
        _LOGGER.debug("model rate limited: %s", message)
        return "rate_limited", "The model server is rate limiting. Try again shortly."
    if isinstance(exc, (APITimeoutError, APIConnectionError)):
        _LOGGER.debug("model connection failure: %s", message)
        return "connection_error", OFFLINE_MESSAGE

    lower = message.lower()
    if "missing credentials" in lower:
        _LOGGER.debug("model credentials missing: %s", message)
        return "auth", "No API key was provided. Add one in Settings."
    connection_indicators = [
        "connection error",
        "connection aborted",
        "failed to establish a new connection",
        "timed out",
        "timeout",
        "connection refused",
    ]
    if any(indicator in lower for indicator in connection_indicators):
        _LOGGER.debug("model connection failure (text): %s", message)
        return "connection_error", OFFLINE_MESSAGE
    _LOGGER.debug("model error: %s", message)
    return "error", message


async def list_models(base_url: str, api_key: str) -> tuple[list[str], str | None]:
    """Model ids the configured backend reports, and why that list is empty.

    The browser cannot ask the backend itself — the model server is not
    necessarily CORS-open, and its address may only be reachable from here —
    so the sidecar asks on the user's behalf and never raises: a failed probe
    is a message the picker can show, not a 500.
    """
    if not await asyncio.to_thread(is_endpoint_reachable, base_url, timeout=0.4):
        return [], OFFLINE_MESSAGE

    try:
        async with AsyncOpenAI(base_url=base_url, api_key=api_key, timeout=2.0) as client:
            page = await asyncio.wait_for(client.models.list(), timeout=2.0)
    except Exception as exc:  # noqa: BLE001 - a probe reports a failure, it never raises
        log.warning("model listing failed (base_url=%s, error=%s)", base_url, type(exc).__name__)
        status, detail = classify_llm_error(exc)
        return [], f"{status}: {detail}"

    # The async SDK returns an `AsyncPage`, whose items live on `.data`; the page
    # itself is not synchronously iterable, so read the payload explicitly. A
    # compatible server with an unusual shape yields no ids rather than a 500.
    items = getattr(page, "data", None) or []
    ids = {str(getattr(model, "id", "") or "") for model in items}
    return sorted(model_id for model_id in ids if model_id), None


async def _probe_llm_health(base_url: str, api_key: str, model_name: str) -> tuple[bool, str]:
    """The actual network probe: socket pre-check, then model list."""

    if not await asyncio.to_thread(is_endpoint_reachable, base_url, timeout=0.3):
        return False, OFFLINE_MESSAGE

    try:
        async with AsyncOpenAI(base_url=base_url, api_key=api_key, timeout=1.2) as client:
            await asyncio.wait_for(client.models.list(), timeout=1.2)
            return True, "LLM backend is reachable."
    except Exception as exc:  # noqa: BLE001 - a probe reports a failure, it never raises
        log.warning("LLM health probe failed (base_url=%s, error=%s)", base_url, type(exc).__name__)
        status, detail = classify_llm_error(exc)
        return False, f"{status}: {detail}"


async def check_llm_health(base_url: str, api_key: str, model_name: str) -> tuple[bool, str]:
    """Non-blocking LLM health probe with an instant socket pre-check.

    Pure probe with no caching: every call re-checks the endpoint. Chat and
    other callers that must see fresh results use this directly; the HTTP route
    uses :func:`probe_llm_health` when it wants a TTL cache.
    """

    return await _probe_llm_health(base_url, api_key, model_name)


async def probe_llm_health(
    base_url: str,
    api_key: str,
    model_name: str,
    now: Callable[[], float] = time.monotonic,
    fresh: bool = False,
) -> dict[str, Any]:
    """Probe with a TTL cache so concurrent tabs cause one upstream probe.

    Returns ``{"healthy", "message", "checked_at", "cached"}``. When ``fresh``
    is true the cache is bypassed and the entry refreshed, so a user-initiated
    "check now" is never stale. Results are keyed on (endpoint, model, key_hash)
    -- never the credential itself, a truncated hash -- and the map is bounded
    by TTL eviction and a size cap.
    """

    key_hash = await asyncio.to_thread(credential_fingerprint, api_key)
    key = (base_url, model_name, key_hash)
    t = now()

    with _PROBE_CACHE_LOCK:
        _evict_stale(t)
        if not fresh:
            entry = _PROBE_CACHE.get(key)
            if entry is not None:
                stored_ts, stored = entry
                if t - stored_ts <= _PROBE_TTL_SECONDS:
                    return {
                        "healthy": stored.healthy,
                        "message": stored.message,
                        "checked_at": stored.checked_at,
                        "cached": True,
                    }

    healthy, message = await _probe_llm_health(base_url, api_key, model_name)
    # checked_at is a calendar instant: stamp it from the wall clock, never
    # from the monotonic value used above for TTL ageing.
    result = ProbeResult(healthy=healthy, message=message, checked_at=_iso_utc(time.time()))

    with _PROBE_CACHE_LOCK:
        _PROBE_CACHE[key] = (t, result)
        _trim_to_cap()

    return {
        "healthy": result.healthy,
        "message": result.message,
        "checked_at": result.checked_at,
        "cached": False,
    }
