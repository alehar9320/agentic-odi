"""Edge-case tests for the self-update engine and background updater."""

from __future__ import annotations

import hashlib
import io
import json
import os
import tarfile
from pathlib import Path

import pytest
from agentic_odi_cli import update


def _archive(tmp_path: Path, version: str) -> tuple[Path, str]:
    payload = tmp_path / "stage" / version / "odi"
    payload.parent.mkdir(parents=True, exist_ok=True)
    payload.write_text("#!/bin/sh\necho odi")
    archive = tmp_path / f"odi_{version}_linux_x86_64.tar.gz"
    with tarfile.open(archive, "w:gz") as tf:
        tf.add(payload.parent, arcname=".")
    return archive, hashlib.sha256(archive.read_bytes()).hexdigest()


def test_parse_version_pads_missing_components() -> None:
    assert update.parse_version("2") == (2, 0, 0)
    assert update.parse_version("v2.1") == (2, 1, 0)


def test_parse_version_ignores_prerelease_and_build_suffixes() -> None:
    assert update.parse_version("v1.2.3-rc1") == (1, 2, 3)
    assert update.parse_version("1.2.3+build.5") == (1, 2, 3)
    assert update.parse_version("1.3.0-beta.1") == (1, 3, 0)


def test_parse_version_keeps_every_component() -> None:
    assert update.parse_version("1.2.3.4") == (1, 2, 3, 4)
    assert update.is_newer("1.2.3.4", "1.2.3") is True
    assert update.is_newer("1.2.3", "1.2.3.4") is False
    assert update.is_newer("1.2.0", "1.2") is False


@pytest.mark.parametrize(
    "bad",
    ["", "1.-2.3", "1_0.2.3", "1..2", "-1.2.3", "v"],
    ids=["empty", "negative", "underscore", "empty-component", "leading-dash", "bare-v"],
)
def test_parse_version_rejects_invalid_versions(bad: str) -> None:
    with pytest.raises(ValueError, match="invalid version"):
        update.parse_version(bad)


def test_latest_release_offers_a_prerelease_tag() -> None:
    payload = json.dumps({"tag_name": "v1.3.0-beta.1"})

    assert update.latest_release("1.2.0", fetch=lambda _u: payload) == "1.3.0-beta.1"


def test_latest_release_fails_soft_on_a_malformed_tag() -> None:
    payload = json.dumps({"tag_name": "garbage!!"})

    assert update.latest_release("1.2.0", fetch=lambda _u: payload) is None


def test_latest_release_fails_soft_on_a_malformed_current_version() -> None:
    payload = json.dumps({"tag_name": "v0.2.0"})

    assert update.latest_release("junk", fetch=lambda _u: payload) is None


def test_perform_update_rejects_a_concurrent_lock(tmp_path: Path) -> None:
    archive, sha = _archive(tmp_path, "0.2.0")
    root = tmp_path / "install"
    root.mkdir()
    (root / ".update.lock").write_text("held")

    with pytest.raises(update.UpdateError, match="already in progress"):
        update.perform_update("0.2.0", archive, sha, root)


@pytest.mark.parametrize("evil", ["../victim", "a/b", "..\\victim", "..", ".", ""])
def test_perform_update_rejects_traversal_versions(tmp_path: Path, evil: str) -> None:
    archive, sha = _archive(tmp_path, "0.2.0")
    root = tmp_path / "install"
    victim = root / "victim"
    victim.mkdir(parents=True)
    (victim / "keep.txt").write_text("precious")

    with pytest.raises(update.UpdateError):
        update.perform_update(evil, archive, sha, root)

    assert (victim / "keep.txt").read_text() == "precious"


def test_perform_update_rejects_an_absolute_version_path(tmp_path: Path) -> None:
    archive, sha = _archive(tmp_path, "0.2.0")
    root = tmp_path / "install"
    victim = tmp_path / "victim"
    victim.mkdir(parents=True)
    (victim / "keep.txt").write_text("precious")

    with pytest.raises(update.UpdateError):
        update.perform_update(str(victim), archive, sha, root)

    assert (victim / "keep.txt").read_text() == "precious"


def test_perform_update_replaces_a_file_with_a_directory(tmp_path: Path) -> None:
    archive, sha = _archive(tmp_path, "0.2.0")
    root = tmp_path / "install"
    (root / "versions").mkdir(parents=True)
    (root / "versions" / "0.2.0").write_text("stale")

    version_dir = update.perform_update("0.2.0", archive, sha, root)

    assert version_dir.is_dir()
    assert (version_dir / "odi").exists()
    assert not (root / ".update.lock").exists()


def test_perform_update_replaces_an_existing_version_directory(tmp_path: Path) -> None:
    archive, sha = _archive(tmp_path, "0.2.0")
    root = tmp_path / "install"
    stale = root / "versions" / "0.2.0"
    stale.mkdir(parents=True)
    (stale / "old.txt").write_text("old")

    version_dir = update.perform_update("0.2.0", archive, sha, root)

    assert version_dir.is_dir()
    assert not (version_dir / "old.txt").exists()


def test_perform_update_cleans_up_on_extraction_failure(tmp_path: Path, monkeypatch) -> None:
    archive, sha = _archive(tmp_path, "0.2.0")
    root = tmp_path / "install"

    def _boom(*args, **kwargs):
        raise RuntimeError("bad archive")

    monkeypatch.setattr(update, "extract_archive", _boom)

    with pytest.raises(RuntimeError, match="bad archive"):
        update.perform_update("0.2.0", archive, sha, root)

    leftovers = list((root / "versions").glob(".extract-*"))
    assert leftovers == []
    assert not (root / ".update.lock").exists()


def test_perform_update_tolerates_a_vanished_lock_file(tmp_path: Path, monkeypatch) -> None:
    archive, sha = _archive(tmp_path, "0.2.0")
    root = tmp_path / "install"
    root.mkdir()
    fd = os.open(root / "fd", os.O_CREAT | os.O_WRONLY)
    missing_lock = root / "missing.lock"
    monkeypatch.setattr(update, "_acquire_lock", lambda _root: (fd, missing_lock))

    version_dir = update.perform_update("0.2.0", archive, sha, root)

    assert version_dir.is_dir()


def test_activate_version_uses_a_marker_on_windows(tmp_path: Path, monkeypatch) -> None:
    install_root = tmp_path / "install"
    install_root.mkdir()
    (install_root / "current.tmp").write_text("stale")
    version_dir = install_root / "versions" / "0.2.0"
    version_dir.mkdir(parents=True)
    monkeypatch.setattr(update.os, "name", "nt")

    update._activate_version(version_dir, install_root)

    assert (install_root / "current").read_text() == str(version_dir)
    assert not (install_root / "current.tmp").exists()


def test_activate_version_replaces_a_stale_symlink(tmp_path: Path) -> None:
    install_root = tmp_path / "install"
    install_root.mkdir()
    (install_root / "current.tmp").write_text("stale")
    version_dir = install_root / "versions" / "0.2.0"
    version_dir.mkdir(parents=True)

    update._activate_version(version_dir, install_root)

    assert (install_root / "current").resolve() == version_dir.resolve()


class _Response:
    def __init__(
        self,
        payload: bytes,
        *,
        headers: dict[str, str] | None = None,
        url: str | None = None,
    ) -> None:
        self._payload = payload
        self._offset = 0
        self.headers = headers or {}
        self.url = url
        self.closed = False

    def close(self) -> None:
        self.closed = True

    def __enter__(self) -> _Response:
        return self

    def __exit__(self, *exc) -> None:
        return None

    def raise_for_status(self) -> None:
        return None

    def read(self, size: int = -1) -> bytes:
        end = len(self._payload) if size < 0 else self._offset + size
        chunk = self._payload[self._offset : end]
        self._offset += len(chunk)
        return chunk

    def iter_bytes(self):
        while chunk := self.read(65536):
            yield chunk


class _FakeHttpxStream:
    """Context manager standing in for ``httpx.stream(...)`` in tests."""

    def __init__(self, response: _Response) -> None:
        self._response = response

    def __enter__(self) -> _Response:
        return self._response

    def __exit__(self, *exc) -> None:
        return None


@pytest.mark.parametrize(
    ("fetcher", "expected"),
    [(update._default_fetch, "body"), (update._default_fetch_bytes, b"body")],
    ids=["fetch", "fetch_bytes"],
)
def test_default_fetchers_read_https_responses(monkeypatch, fetcher, expected) -> None:
    seen: dict = {}

    def fake_stream(method, url, **kwargs):
        seen["method"] = method
        seen["url"] = url
        seen["timeout"] = kwargs.get("timeout")
        seen["follow_redirects"] = kwargs.get("follow_redirects")
        return _FakeHttpxStream(_Response(b"body", url=url))

    monkeypatch.setattr(update.httpx, "stream", fake_stream)

    assert fetcher("https://example.test") == expected
    assert seen == {
        "method": "GET",
        "url": "https://example.test",
        "timeout": 10,
        "follow_redirects": True,
    }


def test_download_uses_the_default_fetchers_without_network(tmp_path: Path, monkeypatch) -> None:
    asset = _asset("0.2.0")
    payload = b"archive bytes"
    digest = hashlib.sha256(payload).hexdigest()
    calls: list[str] = []

    def _stream(method, url, **kwargs):
        calls.append(url)
        if url.endswith("checksums.txt"):
            return _FakeHttpxStream(_Response(f"{digest}  {asset}\n".encode(), url=url))
        return _FakeHttpxStream(_Response(payload, url=url))

    monkeypatch.setattr(update.httpx, "stream", _stream)

    archive = update.download("0.2.0", tmp_path)

    assert archive.read_bytes() == payload
    assert list(tmp_path.iterdir()) == [archive]
    assert [url.rsplit("/", 1)[-1] for url in calls] == ["checksums.txt", asset]


def test_parse_checksums_returns_none_without_a_match() -> None:
    assert update._parse_checksums("abc  other.txt", "wanted.txt") is None


def _asset(version: str) -> str:
    return update.asset_name(version, *update.current_platform())


def test_download_wraps_a_checksum_fetch_failure(tmp_path: Path) -> None:
    def _boom(url: str) -> bytes:
        raise OSError("offline")

    with pytest.raises(update.UpdateError, match="failed to fetch checksums.txt"):
        update.download("0.2.0", tmp_path, fetch_bytes=_boom)


def test_download_requires_a_checksum_entry(tmp_path: Path) -> None:
    def _fetch(url: str) -> bytes:
        return b"deadbeef  other.tar.gz\n"

    with pytest.raises(update.UpdateError, match="no checksum entry"):
        update.download("0.2.0", tmp_path, fetch_bytes=_fetch)


def test_download_wraps_an_archive_fetch_failure(tmp_path: Path) -> None:
    asset = _asset("0.2.0")

    def _fetch_bytes(url: str) -> bytes:
        return f"{'0' * 64}  {asset}\n".encode()

    def _fetch_stream(url: str) -> io.BytesIO:
        raise OSError("offline")

    with pytest.raises(update.UpdateError, match=f"failed to fetch {asset}"):
        update.download("0.2.0", tmp_path, fetch_bytes=_fetch_bytes, fetch_stream=_fetch_stream)


def test_default_fetch_refuses_an_oversized_text_body(monkeypatch) -> None:
    oversized = b"x" * (update.MAX_TEXT_BYTES + 1)
    monkeypatch.setattr(
        update.httpx,
        "stream",
        lambda method, url, **kw: _FakeHttpxStream(_Response(oversized, url=url)),
    )

    with pytest.raises(update.UpdateError, match="exceeds"):
        update._default_fetch("https://example.test/data")
    with pytest.raises(update.UpdateError, match="exceeds"):
        update._default_fetch_bytes("https://example.test/data")


def test_default_fetch_refuses_oversized_content_length_before_reading(monkeypatch) -> None:
    class _UnreadResponse(_Response):
        def read(self, size: int = -1) -> bytes:
            raise AssertionError("body should not be read when Content-Length exceeds limit")

    monkeypatch.setattr(
        update.httpx,
        "stream",
        lambda method, url, **kw: _FakeHttpxStream(
            _UnreadResponse(
                b"small",
                headers={"Content-Length": str(update.MAX_TEXT_BYTES + 1)},
                url=url,
            )
        ),
    )

    with pytest.raises(update.UpdateError, match="exceeds"):
        update._default_fetch("https://example.test/data")
    with pytest.raises(update.UpdateError, match="exceeds"):
        update._default_fetch_bytes("https://example.test/data")


def test_open_https_refuses_non_https_initial_url() -> None:
    with pytest.raises(update.UpdateError, match="refusing non-HTTPS URL"):
        update._open_https("http://insecure.example.test/release.tar.gz")


def test_open_https_follows_and_accepts_an_https_redirect(monkeypatch) -> None:
    final = "https://objects.githubusercontent.com/release.tar.gz"
    monkeypatch.setattr(
        update.httpx,
        "stream",
        lambda method, url, **kw: _FakeHttpxStream(_Response(b"body", url=final)),
    )

    assert update._default_fetch("https://github.com/release.tar.gz") == "body"


def test_open_https_refuses_downgraded_final_response_url(monkeypatch) -> None:
    response = _Response(b"body", url="http://insecure.example.test/data")
    monkeypatch.setattr(
        update.httpx, "stream", lambda method, url, **kw: _FakeHttpxStream(response)
    )

    with pytest.raises(update.UpdateError, match="refusing non-HTTPS URL"):
        update._default_fetch("https://example.test/data")
    assert response.closed is True


def test_download_refuses_an_oversized_archive_stream(tmp_path: Path, monkeypatch) -> None:
    asset = _asset("0.2.0")
    payload = b"x" * 2048
    digest = hashlib.sha256(payload).hexdigest()
    monkeypatch.setattr(update, "MAX_ARCHIVE_BYTES", 1024)

    class _ChunkedStream(io.BytesIO):
        def read(self, size: int | None = -1) -> bytes:
            return super().read(min(size, 512) if size is not None and size >= 0 else size)

    def _fetch_bytes(url: str) -> bytes:
        return f"{digest}  {asset}\n".encode()

    with pytest.raises(update.UpdateError, match="exceeds"):
        update.download(
            "0.2.0",
            tmp_path,
            fetch_bytes=_fetch_bytes,
            fetch_stream=lambda url: _ChunkedStream(payload),
        )
    assert list(tmp_path.iterdir()) == []


def test_download_accepts_an_archive_at_the_exact_bound(tmp_path: Path, monkeypatch) -> None:
    asset = _asset("0.2.0")
    payload = b"x" * 1024
    digest = hashlib.sha256(payload).hexdigest()
    monkeypatch.setattr(update, "MAX_ARCHIVE_BYTES", len(payload))

    def _fetch_bytes(url: str) -> bytes:
        return f"{digest}  {asset}\n".encode()

    archive = update.download(
        "0.2.0",
        tmp_path,
        fetch_bytes=_fetch_bytes,
        fetch_stream=lambda url: io.BytesIO(payload),
    )
    assert archive.read_bytes() == payload
    assert list(tmp_path.iterdir()) == [archive]


def test_download_removes_the_partial_archive_on_stream_failure(tmp_path: Path) -> None:
    asset = _asset("0.2.0")

    class _FailingStream(io.BytesIO):
        def __init__(self) -> None:
            super().__init__(b"part")
            self._sent = False

        def read(self, size: int | None = -1) -> bytes:
            if self._sent:
                raise OSError("connection reset")
            self._sent = True
            return super().read(size)

    def _fetch_bytes(url: str) -> bytes:
        return f"{'0' * 64}  {asset}\n".encode()

    with pytest.raises(update.UpdateError, match=f"failed to fetch {asset}"):
        update.download(
            "0.2.0",
            tmp_path,
            fetch_bytes=_fetch_bytes,
            fetch_stream=lambda url: _FailingStream(),
        )
    assert list(tmp_path.iterdir()) == []


def test_download_preserves_an_existing_archive_when_the_stream_fails_early(
    tmp_path: Path,
) -> None:
    asset = _asset("0.2.0")
    existing = b"previous verified archive"
    dest = tmp_path / asset
    dest.write_bytes(existing)

    def _fetch_bytes(url: str) -> bytes:
        return f"{'0' * 64}  {asset}\n".encode()

    def _fetch_stream(url: str):
        raise OSError("offline")

    with pytest.raises(update.UpdateError, match=f"failed to fetch {asset}"):
        update.download("0.2.0", tmp_path, fetch_bytes=_fetch_bytes, fetch_stream=_fetch_stream)
    assert dest.read_bytes() == existing
    assert list(tmp_path.iterdir()) == [dest]


def test_download_preserves_an_existing_archive_on_checksum_mismatch(tmp_path: Path) -> None:
    asset = _asset("0.2.0")
    existing = b"previous verified archive"
    dest = tmp_path / asset
    dest.write_bytes(existing)

    def _fetch_bytes(url: str) -> bytes:
        return f"{'0' * 64}  {asset}\n".encode()

    with pytest.raises(update.UpdateError, match="checksum mismatch"):
        update.download(
            "0.2.0",
            tmp_path,
            fetch_bytes=_fetch_bytes,
            fetch_stream=lambda url: io.BytesIO(b"corrupt archive"),
        )
    assert dest.read_bytes() == existing
    assert list(tmp_path.iterdir()) == [dest]


def test_download_removes_the_temporary_archive_on_interrupt(tmp_path: Path) -> None:
    asset = _asset("0.2.0")
    existing = b"previous verified archive"
    dest = tmp_path / asset
    dest.write_bytes(existing)

    class _InterruptingStream(io.BytesIO):
        def __init__(self) -> None:
            super().__init__(b"part")
            self._sent = False

        def read(self, size: int | None = -1) -> bytes:
            if self._sent:
                raise KeyboardInterrupt
            self._sent = True
            return super().read(size)

    def _fetch_bytes(url: str) -> bytes:
        return f"{'0' * 64}  {asset}\n".encode()

    with pytest.raises(KeyboardInterrupt):
        update.download(
            "0.2.0",
            tmp_path,
            fetch_bytes=_fetch_bytes,
            fetch_stream=lambda url: _InterruptingStream(),
        )
    assert dest.read_bytes() == existing
    assert list(tmp_path.iterdir()) == [dest]


def test_download_refuses_oversized_content_length_before_reading(
    tmp_path: Path, monkeypatch
) -> None:
    asset = _asset("0.2.0")
    existing = b"previous verified archive"
    dest = tmp_path / asset
    dest.write_bytes(existing)
    monkeypatch.setattr(update, "MAX_ARCHIVE_BYTES", 1024)

    class _UnreadStream(io.BytesIO):
        def __init__(self) -> None:
            super().__init__(b"x" * 2048)
            self.headers = {"Content-Length": "1025"}

        def read(self, size: int | None = -1) -> bytes:
            raise AssertionError("stream should not be read when Content-Length exceeds limit")

    with pytest.raises(update.UpdateError, match="exceeds"):
        update.download(
            "0.2.0",
            tmp_path,
            fetch_bytes=lambda url: f"{'0' * 64}  {asset}\n".encode(),
            fetch_stream=lambda url: _UnreadStream(),
        )
    assert dest.read_bytes() == existing
    assert list(tmp_path.iterdir()) == [dest]


def test_download_refuses_spoofed_small_content_length_on_stream_overflow(
    tmp_path: Path, monkeypatch
) -> None:
    asset = _asset("0.2.0")
    payload = b"x" * 2048
    monkeypatch.setattr(update, "MAX_ARCHIVE_BYTES", 1024)

    class _LyingStream(io.BytesIO):
        def __init__(self) -> None:
            super().__init__(payload)
            self.headers = {"Content-Length": "512"}

        def read(self, size: int | None = -1) -> bytes:
            return super().read(min(size, 512) if size is not None and size >= 0 else size)

    with pytest.raises(update.UpdateError, match="exceeds"):
        update.download(
            "0.2.0",
            tmp_path,
            fetch_bytes=lambda url: f"{'0' * 64}  {asset}\n".encode(),
            fetch_stream=lambda url: _LyingStream(),
        )
    assert list(tmp_path.iterdir()) == []


def test_download_removes_the_temporary_archive_on_timeout(tmp_path: Path) -> None:
    asset = _asset("0.2.0")
    existing = b"previous verified archive"
    dest = tmp_path / asset
    dest.write_bytes(existing)

    class _TimeoutStream(io.BytesIO):
        def __init__(self) -> None:
            super().__init__(b"part")
            self._sent = False

        def read(self, size: int | None = -1) -> bytes:
            if self._sent:
                raise TimeoutError("read timed out")
            self._sent = True
            return super().read(size)

    with pytest.raises(update.UpdateError, match=f"failed to fetch {asset}"):
        update.download(
            "0.2.0",
            tmp_path,
            fetch_bytes=lambda url: f"{'0' * 64}  {asset}\n".encode(),
            fetch_stream=lambda url: _TimeoutStream(),
        )
    assert dest.read_bytes() == existing
    assert list(tmp_path.iterdir()) == [dest]


def _auto_update_paths(monkeypatch, root: Path) -> None:
    monkeypatch.setattr(update.paths, "install_root", lambda: root)
    monkeypatch.setattr(update.paths, "is_frozen", lambda: True)
    monkeypatch.setattr(update.paths, "is_writable_dir", lambda path: True)
    monkeypatch.setattr(update.paths, "state_file", lambda: root / "update.json")


def test_maybe_auto_update_installs_a_newer_release(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "install"
    root.mkdir()
    archive = root / "archive.tar.gz"
    archive.write_bytes(b"payload")
    _auto_update_paths(monkeypatch, root)
    installed: list[tuple] = []
    monkeypatch.setattr(update, "latest_release", lambda current: "0.3.0")
    monkeypatch.setattr(update, "download", lambda version, dest: archive)
    monkeypatch.setattr(update, "perform_update", lambda *args: installed.append(args))

    assert update.maybe_auto_update(no_update=False, now=1000.0) == "0.3.0"
    assert len(installed) == 1


@pytest.mark.parametrize(
    ("frozen", "writable", "lock", "latest"),
    [
        (False, True, False, "0.3.0"),
        (True, False, False, "0.3.0"),
        (True, True, True, "0.3.0"),
        (True, True, False, None),
    ],
)
def test_maybe_auto_update_skips_unavailable_paths(
    tmp_path: Path, monkeypatch, frozen, writable, lock, latest
) -> None:
    root = tmp_path / "install"
    root.mkdir()
    if lock:
        (root / ".update.lock").write_text("held")
    monkeypatch.setattr(update.paths, "install_root", lambda: root)
    monkeypatch.setattr(update.paths, "is_frozen", lambda: frozen)
    monkeypatch.setattr(update.paths, "is_writable_dir", lambda path: writable)
    monkeypatch.setattr(update.paths, "state_file", lambda: root / "update.json")
    monkeypatch.setattr(update, "latest_release", lambda current: latest)

    assert update.maybe_auto_update(no_update=False, now=1000.0) is None


def test_maybe_auto_update_skips_recent_checks(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "install"
    root.mkdir()
    _auto_update_paths(monkeypatch, root)
    update.record_check(root / "update.json", 1000.0)

    assert update.maybe_auto_update(no_update=False, now=1001.0) is None


def test_maybe_auto_update_swallows_failures(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "install"
    root.mkdir()
    _auto_update_paths(monkeypatch, root)

    def _boom(current: str) -> str:
        raise RuntimeError("network down")

    monkeypatch.setattr(update, "latest_release", _boom)

    assert update.maybe_auto_update(no_update=False, now=1000.0) is None
