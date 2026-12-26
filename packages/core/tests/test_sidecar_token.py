"""One sidecar-token loader for every local process (#704)."""

from __future__ import annotations

import os
import secrets
import stat
import subprocess
import sys
import threading
import time
import types
from pathlib import Path
from typing import Any

import pytest
from agentic_odi_core import sidecar_token
from agentic_odi_core.sidecar_token import (
    TOKEN_PATH_ENV,
    is_loopback_url,
    issue_sidecar_token,
    load_sidecar_token,
    sidecar_auth_headers,
    sidecar_token_path,
)


@pytest.fixture
def token_home(tmp_path, monkeypatch):
    path = tmp_path / "studio-token"
    monkeypatch.setenv(TOKEN_PATH_ENV, str(path))
    return path


def test_issue_then_load_round_trips_the_same_token(token_home) -> None:
    issued = issue_sidecar_token()
    assert issued
    assert load_sidecar_token() == issued
    assert issue_sidecar_token() == issued


def test_concurrent_issuers_converge_on_one_token(token_home, monkeypatch) -> None:
    real = secrets.token_urlsafe
    generated: list[str] = []

    def slow(n: int) -> str:
        time.sleep(0.15)
        value = real(n)
        generated.append(value)
        return value

    monkeypatch.setattr(secrets, "token_urlsafe", slow)
    barrier = threading.Barrier(2)
    results: list[str] = []

    def run() -> None:
        barrier.wait(timeout=5)
        results.append(issue_sidecar_token())

    threads = [threading.Thread(target=run) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=5)

    assert len(results) == 2
    assert results[0] == results[1]
    assert len(generated) == 1
    assert token_home.read_text(encoding="utf-8") == results[0]


def test_concurrent_recoverers_on_abandoned_empty_file_converge(token_home, monkeypatch) -> None:
    token_home.touch()
    real = secrets.token_urlsafe
    generated: list[str] = []

    def slow(n: int) -> str:
        time.sleep(0.15)
        value = real(n)
        generated.append(value)
        return value

    monkeypatch.setattr(secrets, "token_urlsafe", slow)
    barrier = threading.Barrier(2)
    results: list[str] = []

    def run() -> None:
        barrier.wait(timeout=5)
        results.append(issue_sidecar_token())

    threads = [threading.Thread(target=run) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=5)

    assert len(results) == 2
    assert results[0] == results[1]
    assert len(generated) == 1
    assert token_home.read_text(encoding="utf-8") == results[0]
    assert stat.S_IMODE(token_home.stat().st_mode) == 0o600


def test_concurrent_subprocesses_converge_on_one_token(token_home) -> None:
    script = (
        "import pathlib, time\n"
        "from agentic_odi_core.sidecar_token import issue_sidecar_token\n"
        "ready = pathlib.Path(__import__('sys').argv[1])\n"
        "while not ready.exists():\n"
        "    time.sleep(0.01)\n"
        "print(issue_sidecar_token(), end='')\n"
    )
    ready_flag = token_home.parent / "go"
    env = os.environ.copy()
    env[TOKEN_PATH_ENV] = str(token_home)
    procs = [
        subprocess.Popen(
            [sys.executable, "-c", script, str(ready_flag)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=env,
        )
        for _ in range(2)
    ]
    time.sleep(0.05)
    ready_flag.touch()
    outputs = [proc.communicate(timeout=10) for proc in procs]

    assert all(proc.returncode == 0 for proc in procs), outputs
    tokens = [out for out, _err in outputs]
    assert tokens[0]
    assert tokens[0] == tokens[1]
    assert token_home.read_text(encoding="utf-8") == tokens[0]


def test_an_abandoned_empty_token_file_is_recovered(token_home) -> None:
    token_home.touch()

    token = issue_sidecar_token()

    assert token
    assert token_home.read_text(encoding="utf-8") == token
    assert stat.S_IMODE(token_home.stat().st_mode) == 0o600


def test_unreadable_existing_token_raises_without_replacing_file(token_home, monkeypatch) -> None:
    token_home.write_text("kept-secret\n", encoding="utf-8")
    real_read_text = Path.read_text

    def refuse(self: Path, *args: object, **kwargs: object) -> str:
        if self == token_home:
            raise PermissionError("denied")
        return real_read_text(self, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(Path, "read_text", refuse)

    with pytest.raises(PermissionError, match="denied"):
        issue_sidecar_token()

    monkeypatch.undo()
    assert token_home.read_text(encoding="utf-8") == "kept-secret\n"


def test_failed_publish_cleans_up_temp_file_without_touching_target(
    token_home, monkeypatch
) -> None:
    def fail_replace(_src: object, _dst: object) -> None:
        raise OSError("replace failed")

    monkeypatch.setattr(os, "replace", fail_replace)

    with pytest.raises(OSError, match="replace failed"):
        issue_sidecar_token()

    assert not token_home.exists()
    assert list(token_home.parent.glob("*.tmp")) == []


def test_windows_lock_and_unlock_protocol(token_home, monkeypatch) -> None:
    calls: list[tuple[int, int]] = []
    fake_msvcrt: Any = types.ModuleType("msvcrt")
    fake_msvcrt.LK_LOCK = 1
    fake_msvcrt.LK_UNLCK = 2

    def fake_locking(_fd: int, mode: int, nbytes: int) -> None:
        calls.append((mode, nbytes))

    fake_msvcrt.locking = fake_locking
    monkeypatch.setattr(sidecar_token.sys, "platform", "win32")
    monkeypatch.setitem(sys.modules, "msvcrt", fake_msvcrt)

    token = issue_sidecar_token()

    assert token
    assert calls == [(fake_msvcrt.LK_LOCK, 1), (fake_msvcrt.LK_UNLCK, 1)]


def test_windows_failed_lock_closes_descriptor_without_unlocking(token_home, monkeypatch) -> None:
    calls: list[tuple[int, int]] = []
    fake_msvcrt: Any = types.ModuleType("msvcrt")
    fake_msvcrt.LK_LOCK = 1
    fake_msvcrt.LK_UNLCK = 2

    def fake_locking(_fd: int, mode: int, nbytes: int) -> None:
        calls.append((mode, nbytes))
        if mode == fake_msvcrt.LK_LOCK:
            raise OSError("lock busy")

    fake_msvcrt.locking = fake_locking
    monkeypatch.setattr(sidecar_token.sys, "platform", "win32")
    monkeypatch.setitem(sys.modules, "msvcrt", fake_msvcrt)

    closed: list[int] = []
    real_close = os.close

    def tracking_close(fd: int) -> None:
        closed.append(fd)
        real_close(fd)

    monkeypatch.setattr(os, "close", tracking_close)

    with pytest.raises(OSError, match="lock busy"):
        issue_sidecar_token()

    assert calls == [(fake_msvcrt.LK_LOCK, 1)]
    assert len(closed) == 1
    assert not token_home.exists()


def test_issued_token_file_is_owner_only(token_home) -> None:
    issue_sidecar_token()
    assert stat.S_IMODE(token_home.stat().st_mode) == 0o600
    assert stat.S_IMODE(token_home.parent.stat().st_mode) == 0o700


def test_load_returns_none_when_nothing_was_issued(token_home) -> None:
    assert load_sidecar_token() is None


def test_token_path_honours_the_env_override(token_home) -> None:
    assert sidecar_token_path() == token_home


@pytest.mark.parametrize(
    "url",
    [
        "http://localhost:8000/mcp",
        "http://api.localhost/mcp",
        "http://127.0.0.1:8000/mcp",
        "http://127.1/mcp",
        "http://[::1]:8000/mcp",
        "http://localhost./mcp",
    ],
)
def test_loopback_spellings_are_local(url: str) -> None:
    assert is_loopback_url(url) is True


@pytest.mark.parametrize(
    "url",
    [
        "https://example.com/mcp",
        "http://192.168.1.20:8000/mcp",
        "not a url",
        "",
    ],
)
def test_remote_spellings_are_not_local(url: str) -> None:
    assert is_loopback_url(url) is False


def test_auth_headers_only_go_to_loopback_carriers(token_home) -> None:
    token = issue_sidecar_token()
    assert sidecar_auth_headers("http://127.0.0.1:8000/mcp") == {"Authorization": f"Bearer {token}"}
    assert sidecar_auth_headers("https://example.com/mcp") is None


def test_auth_headers_absent_without_a_token(token_home) -> None:
    assert sidecar_auth_headers("http://127.0.0.1:8000/mcp") is None


def test_auth_headers_absent_when_the_token_cannot_be_read(token_home, monkeypatch) -> None:
    """An unreadable token file degrades to an anonymous call, never a crash."""
    token_home.write_text("unreadable-token\n", encoding="utf-8")
    real_read_text = Path.read_text

    def refuse(self: Path, *args, **kwargs):
        if self == token_home:
            raise PermissionError("denied")
        return real_read_text(self, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", refuse)

    assert sidecar_auth_headers("http://127.0.0.1:8000/mcp") is None


def test_existing_loose_token_is_tightened_not_rotated(token_home) -> None:
    token_home.parent.mkdir(parents=True, exist_ok=True)
    token_home.write_text("kept-token\n", encoding="utf-8")
    os.chmod(token_home, 0o644)

    assert load_sidecar_token() == "kept-token"
    assert stat.S_IMODE(token_home.stat().st_mode) == 0o600


def test_auth_headers_absent_when_the_token_is_undecodable(token_home) -> None:
    """Invalid UTF-8 bytes in the token file degrade to anonymous calls everywhere."""
    token_home.write_bytes(b"\xff\xfe\x00\x80")

    assert sidecar_auth_headers("http://127.0.0.1:8000/mcp") is None
    assert sidecar_auth_headers("https://example.com/mcp") is None


def test_read_only_token_helpers_preserve_existing_permissions(tmp_path, monkeypatch) -> None:
    token_dir = tmp_path / "profile"
    token_dir.mkdir(mode=0o750)
    os.chmod(token_dir, 0o750)
    token_file = token_dir / "studio-token"
    token_file.write_text("kept-token\n", encoding="utf-8")
    os.chmod(token_file, 0o640)
    monkeypatch.setenv(TOKEN_PATH_ENV, str(token_file))

    assert load_sidecar_token(repair_permissions=False) == "kept-token"
    assert sidecar_auth_headers("http://127.0.0.1:8100/api/config", repair_permissions=False) == {
        "Authorization": "Bearer kept-token"
    }
    assert stat.S_IMODE(token_dir.stat().st_mode) == 0o750
    assert stat.S_IMODE(token_file.stat().st_mode) == 0o640
