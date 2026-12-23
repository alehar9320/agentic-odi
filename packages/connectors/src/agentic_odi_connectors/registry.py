"""JSON-backed registry of named connector configurations."""

from __future__ import annotations

import json
import os
import tempfile
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, cast

from agentic_odi_connectors.models import ConnectorConfig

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


class UnknownConnectorKindError(ValueError):
    def __init__(self, kind: str) -> None:
        self.kind = kind
        super().__init__(f"Unknown connector kind: {kind}")


class DuplicateConnectorError(ValueError):
    def __init__(self, name: str) -> None:
        self.name = name
        super().__init__(f"Connector already exists: {name}")


class ConnectorNotFoundError(ValueError):
    def __init__(self, name: str) -> None:
        self.name = name
        super().__init__(f"Connector not found: {name}")


def _known_kinds() -> set[str]:
    from agentic_odi_connectors.factory import known_kinds

    return known_kinds()


class ConnectorRegistry:
    """Persists connector configs to a JSON file."""

    def __init__(self, path: Path) -> None:
        self.path = path

    def add(self, config: ConnectorConfig) -> None:
        if config.kind not in _known_kinds():
            raise UnknownConnectorKindError(config.kind)
        with self._locked():
            connectors = self._load()
            if any(existing.name == config.name for existing in connectors):
                raise DuplicateConnectorError(config.name)
            connectors.append(config)
            self._save(connectors)

    def list_all(self) -> list[ConnectorConfig]:
        return self._load()

    def get(self, name: str) -> ConnectorConfig:
        for config in self._load():
            if config.name == name:
                return config
        raise ConnectorNotFoundError(name)

    def delete(self, name: str) -> bool:
        with self._locked():
            connectors = self._load()
            kept = [config for config in connectors if config.name != name]
            if len(kept) == len(connectors):
                raise ConnectorNotFoundError(name)
            self._save(kept)
            return True

    def _load(self) -> list[ConnectorConfig]:
        if not self.path.exists():
            return []
        with self.path.open(encoding="utf-8") as handle:
            payload: dict[str, Any] = json.load(handle)
        raw_connectors = payload.get("connectors", [])
        return [ConnectorConfig.model_validate(item) for item in raw_connectors]

    @contextmanager
    def _locked(self) -> Iterator[None]:
        """Serialize read-modify-write cycles across CLI/sidecar processes.

        The lock file itself is deliberately never unlinked: deleting it
        while held would let the next opener create a fresh inode and lock
        that instead, breaking mutual exclusion. Reads stay lock-free —
        saves are atomic replaces, so readers see a complete old or new file.
        """
        with _thread_lock_for(self.path):
            self.path.parent.mkdir(parents=True, exist_ok=True)
            lock_path = self.path.parent / (self.path.name + ".lock")
            fd = os.open(lock_path, os.O_CREAT | os.O_RDWR, 0o600)
            locked = False
            try:
                if os.name == "nt":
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
                        if os.name == "nt":
                            import msvcrt

                            lock_api = cast(Any, msvcrt)
                            lock_api.locking(fd, lock_api.LK_UNLCK, 1)
                        else:
                            import fcntl

                            fcntl.flock(fd, fcntl.LOCK_UN)
                finally:
                    os.close(fd)

    def _save(self, connectors: list[ConnectorConfig]) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        payload = {"connectors": [item.model_dump(mode="json") for item in connectors]}
        # Connector settings can carry credentials, so the file is created
        # owner-only and replaced atomically: a crash mid-write must not leave
        # a truncated registry behind.
        descriptor, temp_name = tempfile.mkstemp(
            dir=self.path.parent, prefix=".connectors-", suffix=".tmp"
        )
        temp_path = Path(temp_name)
        handle = None
        try:
            os.chmod(temp_path, 0o600)
            handle = os.fdopen(descriptor, "w", encoding="utf-8")
            with handle:
                json.dump(payload, handle, indent=2)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temp_path, self.path)
        finally:
            if handle is None:
                os.close(descriptor)
            # After a successful replace the temp name is already gone; on any
            # failure this drops the partial file before the error propagates.
            temp_path.unlink(missing_ok=True)
