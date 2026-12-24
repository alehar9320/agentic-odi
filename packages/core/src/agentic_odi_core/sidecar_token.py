"""Resolve the per-install sidecar token and issue one on first run (#704).

The token lives in the user's profile directory so every local process
(Studio sidecar, MCP server, CLI) shares the same key for one install.
It is issued lazily on first use and reused thereafter. This module is
the one loader all three import — previously the logic was restated in
the sidecar and the MCP server, and the CLI sent no token at all.

The token file is written with mode ``0o600`` and its directory with
``0o700`` so a shared machine cannot read the bearer capability that
gates the sidecar. Existing loose tokens are tightened on read,
without being rotated, so a previously issued token keeps working.
"""

from __future__ import annotations

import ipaddress
import logging
import os
import secrets
import socket
import time
from pathlib import Path
from urllib.parse import urlparse

from agentic_odi_core.paths import STUDIO_TOKEN_ENV, sidecar_token_path

TOKEN_PATH_ENV = STUDIO_TOKEN_ENV

log = logging.getLogger(__name__)

# The token is a bearer capability, not a config value: it must not be
# readable by other users on a shared machine.
TOKEN_FILE_MODE = 0o600
TOKEN_DIR_MODE = 0o700


def _tighten(path: Path) -> None:
    """Tighten the mode of a token file and its directory in place.

    Existing loose tokens are repaired without being rotated, so a token
    issued before this fix keeps working. A refused chmod (managed
    profile, non-POSIX platform) is never fatal.
    """
    for target, mode in ((path, TOKEN_FILE_MODE), (path.parent, TOKEN_DIR_MODE)):
        try:
            target.chmod(mode)
        except OSError as exc:
            log.warning("could not tighten token path permissions (%s)", type(exc).__name__)


def load_sidecar_token(*, repair_permissions: bool = True) -> str | None:
    """Return the stored token, or ``None`` when none has been issued yet.

    Set ``repair_permissions=False`` for read-only callers such as
    diagnostics that must not mutate token or directory permissions.
    """
    path = sidecar_token_path()
    if not path.is_file():
        return None
    token = path.read_text(encoding="utf-8").strip()
    if not token:
        return None
    if repair_permissions:
        _tighten(path)
    return token


def _read_token(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8").strip()
    except OSError:
        return ""


def _await_token(path: Path) -> str:
    """Poll for a concurrent issuer's write to land (~0.5s budget)."""
    for _ in range(50):
        token = _read_token(path)
        if token:
            return token
        time.sleep(0.01)
    return ""


def issue_sidecar_token() -> str:
    """Issue (or return) the per-install sidecar token.

    Issuance is create-exclusive: exactly one concurrent first-launch process
    creates the file, and every other issuer converges on that winner's token
    instead of truncate-writing its own — the check-then-truncate shape let two
    processes hold different tokens for one install (split-brain 401s) until
    restart. An empty file left by a crashed issuer is recovered by
    unlink-if-still-empty and retry.
    """
    path = sidecar_token_path()
    for _attempt in range(3):
        existing = _read_token(path)
        if existing:
            _tighten(path)
            return existing
        token = secrets.token_urlsafe(32)
        path.parent.mkdir(parents=True, exist_ok=True, mode=TOKEN_DIR_MODE)
        # Create with an explicit mode rather than relying on the process umask,
        # so the token is never world- or group-readable, even briefly.
        try:
            fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, TOKEN_FILE_MODE)
        except FileExistsError:
            winner = _await_token(path)
            if winner:
                _tighten(path)
                return winner
            try:
                if not _read_token(path):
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
            except OSError as unlink_exc:
                log.warning("could not remove partial token file (%s)", type(unlink_exc).__name__)
            raise
        _tighten(path)
        return token
    raise RuntimeError("could not issue the sidecar token: issuers did not converge")


def is_loopback_url(url: str) -> bool:
    """True when ``url`` names this machine only.

    Spellings are canonicalized first: trailing dots, ``*.localhost``
    names (RFC 6761), and shorthand IPv4 forms resolvers accept
    (``127.1``) all name this machine. Anything unparseable is remote --
    the safe direction for a security predicate. Mirrors the sidecar's
    ``is_loopback_base`` so every local client scopes the token alike.
    """
    host = (urlparse(url).hostname or "").lower().rstrip(".")
    if host == "localhost" or host.endswith(".localhost"):
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        pass
    try:
        return ipaddress.ip_address(socket.inet_aton(host)).is_loopback
    except (OSError, ValueError):
        return False


def sidecar_auth_headers(
    url: str,
    *,
    repair_permissions: bool = True,
) -> dict[str, str] | None:
    """Bearer headers for a loopback MCP URL, else ``None``.

    The token is the credential for this machine's API, so a foreign or
    LAN URL must never receive it — the same origin rule the sidecar's
    MCP client applies. A token file that cannot be read is treated as
    absent: a client degrades to an anonymous call instead of failing
    before it sends anything. Set ``repair_permissions=False`` to keep
    reads strictly non-mutating.
    """
    try:
        token = load_sidecar_token(repair_permissions=repair_permissions)
    except (OSError, UnicodeDecodeError) as exc:
        log.warning("could not read the sidecar token (%s)", type(exc).__name__)
        return None
    if token and is_loopback_url(url):
        return {"Authorization": f"Bearer {token}"}
    return None
