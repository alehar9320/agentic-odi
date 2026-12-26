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
import sys
import tempfile
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, cast
from urllib.parse import urlparse

from agentic_odi_core.paths import STUDIO_TOKEN_ENV, sidecar_token_path

TOKEN_PATH_ENV = STUDIO_TOKEN_ENV

log = logging.getLogger(__name__)

# The token is a bearer capability, not a config value: it must not be
# readable by other users on a shared machine.
TOKEN_FILE_MODE = 0o600
TOKEN_DIR_MODE = 0o700

_THREAD_LOCKS_GUARD = threading.Lock()
_THREAD_LOCKS: dict[Path, threading.Lock] = {}


def _thread_lock_for(path: Path) -> threading.Lock:
    key = path.resolve()
    with _THREAD_LOCKS_GUARD:
        lock = _THREAD_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _THREAD_LOCKS[key] = lock
        return lock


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
    except FileNotFoundError:
        return ""


@contextmanager
def _token_lock(path: Path) -> Iterator[None]:
    """Serialize token issuance and empty-file recovery across threads and processes.

    The lock file itself is deliberately never unlinked: deleting it while held
    would let the next opener create a fresh inode and lock that instead,
    breaking mutual exclusion.
    """
    with _thread_lock_for(path):
        path.parent.mkdir(parents=True, exist_ok=True, mode=TOKEN_DIR_MODE)
        lock_path = path.parent / f".{path.name}.lock"
        fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, TOKEN_FILE_MODE)
        locked = False
        try:
            if sys.platform == "win32":
                import msvcrt

                # msvcrt has no stubs on POSIX, so mypy cannot see these attrs.
                lock_api = cast(Any, msvcrt)
                lock_api.locking(fd, lock_api.LK_LOCK, 1)
            else:
                import fcntl

                fcntl.flock(fd, fcntl.LOCK_EX)
            locked = True
            yield
        finally:
            try:
                if locked:
                    if sys.platform == "win32":
                        import msvcrt

                        lock_api = cast(Any, msvcrt)
                        lock_api.locking(fd, lock_api.LK_UNLCK, 1)
                    else:
                        import fcntl

                        fcntl.flock(fd, fcntl.LOCK_UN)
            finally:
                os.close(fd)


def _write_token_atomically(path: Path, token: str) -> None:
    """Write ``token`` to a private temp file and atomically replace ``path``."""
    fd, tmp_name = tempfile.mkstemp(
        dir=path.parent,
        prefix=f".{path.name}.",
        suffix=".tmp",
    )
    tmp_path = Path(tmp_name)
    handle = None
    installed = False
    try:
        handle = os.fdopen(fd, "w", encoding="utf-8")
        with handle:
            handle.write(token)
            handle.flush()
            os.fsync(handle.fileno())
        try:
            os.chmod(tmp_path, TOKEN_FILE_MODE)
        except OSError as exc:
            log.warning("could not set temp token file permissions (%s)", type(exc).__name__)
        os.replace(tmp_path, path)
        installed = True
    finally:
        if handle is None:
            os.close(fd)
        if not installed:
            try:
                tmp_path.unlink(missing_ok=True)
            except OSError as unlink_exc:
                log.warning(
                    "could not remove partial token file (%s)",
                    type(unlink_exc).__name__,
                )


def issue_sidecar_token() -> str:
    """Issue (or return) the per-install sidecar token.

    Concurrent first launches and empty-file recoveries are serialized via
    ``_token_lock`` and published atomically with ``os.replace``, so every
    process converges on one token without partial-read or unlink races.
    """
    path = sidecar_token_path()
    existing = _read_token(path)
    if existing:
        _tighten(path)
        return existing

    with _token_lock(path):
        existing = _read_token(path)
        if existing:
            _tighten(path)
            return existing
        token = secrets.token_urlsafe(32)
        _write_token_atomically(path, token)
        _tighten(path)
        return token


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
