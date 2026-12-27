"""Self-update engine primitives (checksum, extraction, atomic version swap)."""

from __future__ import annotations

import base64
import hashlib
import json
import os
import platform
import shutil
import tarfile
import tempfile
import zipfile
import zlib
from collections.abc import Callable, Iterator, Mapping
from pathlib import Path
from typing import BinaryIO, cast
from urllib.parse import urljoin, urlparse

import httpx

from agentic_odi_cli import paths
from agentic_odi_cli.version import __version__

RELEASES_API = "https://api.github.com/repos/alehar9320/agentic-odi/releases/latest"
CHECK_INTERVAL_SECONDS = 86400
_RELEASES_DOWNLOAD = "https://github.com/alehar9320/agentic-odi/releases/download"

#: Text payloads (release JSON, checksums.txt) are kilobytes; anything near
#: this bound is not a release document.
MAX_TEXT_BYTES = 1_000_000
#: CLI archives were ~37 MB at 0.14.0; the archive streams to disk under
#: this bound (~7x headroom) instead of being read whole into memory.
MAX_ARCHIVE_BYTES = 256 * 1024 * 1024
_CHUNK_SIZE = 64 * 1024
_MAX_REDIRECTS = 20
_REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})
#: Minisign public key pinning the release-signing key. This is the same
#: blob as ``updater.pubkey`` in ``apps/studio/src-tauri/tauri.conf.json`` —
#: the desktop updater and this CLI trust one keypair, so rotating it means
#: updating both places together.
UPDATE_SIGNING_PUBKEY = (
    "dW50cnVzdGVkIGNvbW1lbnQ6IG1pbmlzaWduIHB1YmxpYyBrZXk6IEI4RDFFN0YwQ0ZDMENBNjQK"
    "UldSa3lzRFA4T2ZSdUhwMXM0K2gyM1ZGc2EvaHJqNDhkTkNYM1BkdU9XMXhWVk5RZXdqalZaTDcK"
)

_SYSTEM_MAP = {"Linux": "linux", "Darwin": "macos", "Windows": "windows"}
_ARCH_MAP = {
    "x86_64": "x86_64",
    "AMD64": "x86_64",
    "arm64": "arm64",
    "aarch64": "arm64",
}


class UpdateError(Exception):
    """Raised when an update cannot be performed."""


def parse_version(s: str) -> tuple[int, ...]:
    """Parse a version string into numeric components, zero-padded to three.

    A ``-prerelease``/``+build`` suffix is dropped (precedence is decided on
    the numeric core), every component is kept, and anything that is not a
    non-empty run of ASCII digits is rejected by name.
    """
    cleaned = s.strip()
    if cleaned[:1] in ("v", "V"):
        cleaned = cleaned[1:]
    core = cleaned.split("-", 1)[0].split("+", 1)[0]
    parts = core.split(".")
    if not core or any(not part.isascii() or not part.isdigit() for part in parts):
        raise ValueError(f"invalid version: {s!r}")
    nums = [int(part) for part in parts]
    while len(nums) < 3:
        nums.append(0)
    return tuple(nums)


def is_newer(latest: str, current: str) -> bool:
    """Return True if ``latest`` is strictly newer than ``current``."""
    latest_nums = parse_version(latest)
    current_nums = parse_version(current)
    width = max(len(latest_nums), len(current_nums))
    padded_latest = latest_nums + (0,) * (width - len(latest_nums))
    padded_current = current_nums + (0,) * (width - len(current_nums))
    return padded_latest > padded_current


def asset_name(version: str, os_name: str, arch: str) -> str:
    """Return the release asset filename for a version/platform combination."""
    ext = "zip" if os_name == "windows" else "tar.gz"
    return f"odi_{version}_{os_name}_{arch}.{ext}"


def current_platform() -> tuple[str, str]:
    """Map the running host to the release ``(os, arch)`` identifiers."""
    os_name = _SYSTEM_MAP.get(platform.system(), platform.system().lower())
    arch = _ARCH_MAP.get(platform.machine(), platform.machine().lower())
    return os_name, arch


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(_CHUNK_SIZE), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_checksum(path: Path, expected_hex: str) -> bool:
    """Return True if the SHA-256 of ``path`` matches ``expected_hex``."""
    return _file_sha256(path).lower() == expected_hex.strip().lower()


def extract_archive(archive: Path, dest: Path) -> None:
    """Extract ``archive`` (``.zip`` or ``.tar.gz``) into ``dest``.

    Release tarballs wrap the bundle in a single ``odi/`` directory. That
    wrapper is stripped so ``dest`` holds the bundle itself, which is the
    layout the launcher and ``install.sh`` expect.
    """
    dest.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=".unpack-", dir=dest))
    try:
        if archive.name.endswith(".zip"):
            with zipfile.ZipFile(archive) as zf:
                zf.extractall(staging)  # nosec B202 - ZipFile strips absolute/'..' member paths
        else:
            with tarfile.open(archive, "r:gz") as tf:
                tf.extractall(staging, filter="data")

        entries = [p for p in staging.iterdir() if p.name != "__MACOSX"]
        wrapped = len(entries) == 1 and entries[0].name == "odi" and entries[0].is_dir()
        root = entries[0] if wrapped else staging
        for item in list(root.iterdir()):
            shutil.move(str(item), str(dest / item.name))
    finally:
        shutil.rmtree(staging, ignore_errors=True)


def _acquire_lock(install_root: Path) -> tuple[int, Path]:
    lock_path = install_root / ".update.lock"
    try:
        fd = os.open(lock_path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError as exc:
        raise UpdateError("update already in progress") from exc
    return fd, lock_path


def _activate_version(version_dir: Path, install_root: Path) -> None:
    current = install_root / "current"
    if os.name == "nt":
        marker_tmp = install_root / "current.tmp"
        if marker_tmp.exists() or marker_tmp.is_symlink():
            marker_tmp.unlink()
        marker_tmp.write_text(str(version_dir))
        os.replace(marker_tmp, current)
        return

    tmp_link = install_root / "current.tmp"
    if tmp_link.is_symlink() or tmp_link.exists():
        tmp_link.unlink()
    os.symlink(version_dir, tmp_link)
    os.replace(tmp_link, current)


def perform_update(
    version: str,
    archive_path: Path,
    expected_sha: str,
    install_root: Path,
) -> Path:
    """Verify, extract, and atomically activate ``version``; return its dir."""
    # The version names a directory this function recursively deletes and
    # replaces, so it must be one plain path segment: separators, ``.``/
    # ``..``, absolute paths, and the empty string would let a crafted
    # version (CLI flag or release tag) escape ``versions/`` entirely.
    if not version or version in {".", ".."} or "/" in version or "\\" in version:
        raise UpdateError(f"invalid version: {version!r}")
    install_root = Path(install_root)
    versions = install_root / "versions"
    versions.mkdir(parents=True, exist_ok=True)

    lock_fd, lock_path = _acquire_lock(install_root)
    try:
        if not verify_checksum(archive_path, expected_sha):
            raise UpdateError(f"checksum mismatch for {archive_path.name}")

        final_dir = versions / version
        if final_dir.resolve().parent != versions.resolve():
            raise UpdateError(f"invalid version: {version!r}")
        tmp_dir = Path(tempfile.mkdtemp(prefix=".extract-", dir=versions))
        try:
            extract_archive(archive_path, tmp_dir)
            if final_dir.is_symlink() or final_dir.is_file():
                final_dir.unlink()
            elif final_dir.is_dir():
                shutil.rmtree(final_dir)
            os.replace(tmp_dir, final_dir)
        except BaseException:
            shutil.rmtree(tmp_dir, ignore_errors=True)
            raise

        _activate_version(final_dir, install_root)
        return final_dir
    finally:
        os.close(lock_fd)
        try:
            lock_path.unlink()
        except FileNotFoundError:
            pass


def should_check(state_file: Path, now: float) -> bool:
    """Return True if an update check is due (missing/corrupt state ⇒ due)."""
    try:
        data = json.loads(Path(state_file).read_text())
        last_check = float(data["last_check"])
    except (OSError, ValueError, KeyError, TypeError):
        return True
    return (now - last_check) >= CHECK_INTERVAL_SECONDS


def record_check(state_file: Path, now: float) -> None:
    """Persist the timestamp of the most recent check."""
    path = Path(state_file)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"last_check": now}))


def _require_https(url: str) -> None:
    """Reject anything that is not plain HTTPS before it can be opened."""
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise UpdateError(f"refusing non-HTTPS URL: {url}")


def _redirect_target(response: object, base_url: str) -> str | None:
    """Return the resolved redirect target URL if ``response`` is a redirect."""
    next_request = getattr(response, "next_request", None)
    if next_request is not None:
        return str(next_request.url)
    status_code = getattr(response, "status_code", None)
    if status_code not in _REDIRECT_STATUSES:
        return None
    headers = getattr(response, "headers", None)
    if headers is None or not hasattr(headers, "get"):
        return None
    location = headers.get("location") or headers.get("Location")
    if not location:
        return None
    return urljoin(base_url, str(location))


def _iter_bounded_zlib(
    raw_chunks: Iterator[bytes],
    *,
    encoding: str,
    url: str,
    chunk_size: int = _CHUNK_SIZE,
) -> Iterator[bytes]:
    """Yield decompressed chunks of at most ``chunk_size`` bytes."""
    if encoding == "gzip":
        decompressor = zlib.decompressobj(zlib.MAX_WBITS | 16)
        raw_deflate_fallback = False
    else:
        decompressor = zlib.decompressobj()
        raw_deflate_fallback = True

    first_chunk = True
    for raw_chunk in raw_chunks:
        if not raw_chunk:
            continue
        buf = raw_chunk
        while buf:
            try:
                decoded = decompressor.decompress(buf, max_length=chunk_size)
            except zlib.error as exc:
                if first_chunk and raw_deflate_fallback:
                    decompressor = zlib.decompressobj(-zlib.MAX_WBITS)
                    try:
                        decoded = decompressor.decompress(buf, max_length=chunk_size)
                    except zlib.error as inner_exc:
                        raise UpdateError(
                            f"failed to decode {encoding} response from {url}: {inner_exc}"
                        ) from inner_exc
                else:
                    raise UpdateError(
                        f"failed to decode {encoding} response from {url}: {exc}"
                    ) from exc
            first_chunk = False
            if decoded:
                yield decoded
            buf = decompressor.unconsumed_tail
            if not buf and not decoded:
                break

    while True:
        try:
            flushed = decompressor.flush(chunk_size)
        except zlib.error as exc:
            raise UpdateError(f"failed to decode {encoding} response from {url}: {exc}") from exc
        if not flushed:
            break
        yield flushed


def _response_chunks(response: object, url: str) -> Iterator[bytes]:
    """Return a bounded chunk iterator without unbounded HTTP decompression."""
    headers = getattr(response, "headers", None)
    encoding_header = ""
    if headers is not None and hasattr(headers, "get"):
        encoding_header = str(
            headers.get("content-encoding") or headers.get("Content-Encoding") or ""
        )
    encodings = [part.strip().lower() for part in encoding_header.split(",") if part.strip()]

    if hasattr(response, "_content"):
        # Eager test responses (e.g. httpx.Response(200, content=...)) already
        # hold decoded bytes in ``_content`` and mark the raw stream consumed.
        content = bytes(response._content)
        return (content[i : i + _CHUNK_SIZE] for i in range(0, len(content), _CHUNK_SIZE))

    if not encodings or encodings == ["identity"]:
        iter_raw = getattr(response, "iter_raw", None)
        if callable(iter_raw):
            return cast(Iterator[bytes], iter_raw(chunk_size=_CHUNK_SIZE))
        return cast(Iterator[bytes], response.iter_bytes())  # type: ignore[attr-defined]

    if encodings in (["gzip"], ["deflate"]):
        iter_raw = getattr(response, "iter_raw", None)
        if callable(iter_raw):
            raw_iter = cast(Iterator[bytes], iter_raw(chunk_size=_CHUNK_SIZE))
            return _iter_bounded_zlib(
                raw_iter, encoding=encodings[0], url=url, chunk_size=_CHUNK_SIZE
            )
        raise UpdateError(f"cannot bound compressed response from {url} without raw streaming")

    raise UpdateError(f"unsupported Content-Encoding {encoding_header!r} from {url}")


class _HttpxStream:
    """File-like, single-pass view over an httpx streaming response.

    ``_open_https`` returns one so the bounded text reader and the archive
    downloader keep their ``read(size)`` contract while the transport is
    httpx. Redirects are followed hop-by-hop with ``_require_https`` enforced
    before every redirect target is dispatched, and ``Accept-Encoding:
    identity`` plus bounded raw/zlib chunking prevents compressed responses
    from allocating unbounded buffers before size checks run.
    """

    def __init__(self, url: str) -> None:
        _require_https(url)
        self._url = url
        self._context: object | None = None
        self._response: httpx.Response | None = None
        self._chunks: Iterator[bytes] | None = None
        self._pending = bytearray()
        self._eof = False

    def __enter__(self) -> _HttpxStream:
        current_url = self._url
        redirects = 0
        while True:
            _require_https(current_url)
            context = httpx.stream(
                "GET",
                current_url,
                timeout=10,
                follow_redirects=False,
                headers={"Accept-Encoding": "identity"},
            )
            response = context.__enter__()
            close_now = True
            try:
                next_url = _redirect_target(response, current_url)
                if next_url is not None:
                    if redirects >= _MAX_REDIRECTS:
                        raise UpdateError(f"too many redirects fetching {self._url}")
                    _require_https(next_url)
                    redirects += 1
                    current_url = next_url
                    continue
                response.raise_for_status()
                _require_https(str(response.url))
                chunks = _response_chunks(response, current_url)
                close_now = False
            finally:
                if close_now:
                    response.close()
                    context.__exit__(None, None, None)
            self._context = context
            self._response = response
            self._chunks = chunks
            return self

    def __exit__(self, *exc_info: object) -> None:
        if self._response is not None:
            self._response.close()
            self._response = None
        if self._context is not None:
            self._context.__exit__(None, None, None)  # type: ignore[attr-defined]
            self._context = None

    @property
    def headers(self) -> Mapping[str, str]:
        return self._response.headers if self._response is not None else {}

    @property
    def url(self) -> str:
        return str(self._response.url) if self._response is not None else ""

    def read(self, size: int = -1) -> bytes:
        if size is None or size < 0:
            while not self._eof:
                self._fill()
            data = bytes(self._pending)
            self._pending.clear()
            return data
        while len(self._pending) < size and not self._eof:
            self._fill()
        data = bytes(self._pending[:size])
        del self._pending[:size]
        return data

    def _fill(self) -> None:
        if self._chunks is None:
            self._eof = True
            return
        try:
            self._pending.extend(next(self._chunks))
        except StopIteration:
            self._eof = True

    def close(self) -> None:
        self.__exit__(None, None, None)


def _open_https(url: str) -> BinaryIO:
    return cast(BinaryIO, _HttpxStream(url))


def _check_content_length(response: object, limit: int, label: str) -> None:
    headers = getattr(response, "headers", None)
    if headers is None or not hasattr(headers, "get"):
        return
    raw = headers.get("Content-Length")
    if raw is None:
        raw = headers.get("content-length")
    if raw is None:
        return
    try:
        length = int(str(raw).strip())
    except ValueError:
        return
    if length > limit:
        raise UpdateError(f"{label} exceeds {limit} bytes; refusing it")


def _read_bounded(response: BinaryIO, limit: int, url: str) -> bytes:
    _check_content_length(response, limit, f"response from {url}")
    payload = response.read(limit + 1)
    if len(payload) > limit:
        raise UpdateError(f"response from {url} exceeds {limit} bytes; refusing it")
    return payload


def _default_fetch(url: str) -> str:
    with _open_https(url) as response:
        return _read_bounded(response, MAX_TEXT_BYTES, url).decode("utf-8")


def _default_fetch_bytes(url: str) -> bytes:
    with _open_https(url) as response:
        return _read_bounded(response, MAX_TEXT_BYTES, url)


def _default_fetch_stream(url: str) -> BinaryIO:
    return _open_https(url)


def latest_release(current: str, *, fetch: Callable[[str], str] | None = None) -> str | None:
    """Return the latest release version if newer than ``current``, else None."""
    fetcher = fetch if fetch is not None else _default_fetch
    try:
        payload = json.loads(fetcher(RELEASES_API))
        tag = str(payload["tag_name"]).strip()
        latest = tag.lstrip("v")
        if is_newer(latest, current):
            return latest
        return None
    except Exception:  # noqa: BLE001
        return None


def _parse_checksums(text: str, filename: str) -> str | None:
    """Return the SHA-256 hex for ``filename`` from a sha256sum-format body."""
    for line in text.splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[1] == filename:
            return parts[0]
    return None


def _minisign_payload(text: str) -> bytes:
    """The base64 payload line of a minisign pubkey/signature file (line 2)."""
    lines = [line.strip() for line in text.strip().splitlines() if line.strip()]
    if len(lines) < 2:
        raise UpdateError("malformed minisign data: missing payload line")
    try:
        return base64.b64decode(lines[1], validate=True)
    except ValueError as exc:
        raise UpdateError("malformed minisign data: payload is not base64") from exc


def _pinned_public_key() -> tuple[bytes, bytes]:
    """``(key_id, public_key_bytes)`` from the pinned minisign pubkey blob.

    The pinned blob is the base64-of-text form ``tauri.conf.json`` carries;
    a plain two-line pubkey text is accepted too (tests pin their own).
    """
    blob = UPDATE_SIGNING_PUBKEY.strip()
    try:
        text = blob if "\n" in blob else base64.b64decode(blob, validate=True).decode("utf-8")
    except (ValueError, UnicodeDecodeError) as exc:
        raise UpdateError("pinned updater public key is malformed") from exc
    raw = _minisign_payload(text)
    if len(raw) != 42 or raw[:2] != b"Ed":
        raise UpdateError("pinned updater public key is malformed")
    return raw[2:10], raw[10:]


def _verify_checksums_signature(checksums: bytes, signature_file: bytes) -> None:
    """Refuse unless ``signature_file`` is a valid signature over ``checksums``.

    Minisign format: the payload is ``algo(2) + key_id(8) + signature(64)``;
    ``Ed`` signs the raw bytes, ``ED`` signs BLAKE2b-512 of them (prehashed).
    The key id must match the pinned public key's.
    """
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey

    expected_key_id, public_key_bytes = _pinned_public_key()

    try:
        signature_text = signature_file.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise UpdateError("invalid checksums.txt signature: not text") from exc
    raw = _minisign_payload(signature_text)
    if len(raw) != 74 or raw[:2] not in (b"Ed", b"ED"):
        raise UpdateError("invalid checksums.txt signature: malformed payload")
    if raw[2:10] != expected_key_id:
        raise UpdateError("checksums.txt signature key does not match the pinned key")
    message = hashlib.blake2b(checksums, digest_size=64).digest() if raw[:2] == b"ED" else checksums
    try:
        Ed25519PublicKey.from_public_bytes(public_key_bytes).verify(raw[10:], message)
    except InvalidSignature as exc:
        raise UpdateError("checksums.txt signature verification failed") from exc


def download(
    version: str,
    dest_dir: Path,
    *,
    fetch_bytes: Callable[[str], bytes] | None = None,
    fetch_stream: Callable[[str], BinaryIO] | None = None,
) -> tuple[Path, str]:
    """Download and verify the release archive for ``version``.

    The archive streams into a temporary file beside ``dest`` in chunks
    under ``MAX_ARCHIVE_BYTES`` — it is never held whole in memory. The
    destination is replaced atomically only after the checksum verifies;
    a pre-existing destination is untouched on any failure, and the
    temporary file is removed even on interruption. The checksum manifest
    and its signature still come through the bounded ``fetch_bytes`` seam.

    Returns ``(archive_path, manifest_digest)``: the digest comes from the
    signature-verified ``checksums.txt``, never from hashing the archive
    itself, so callers thread exactly that value into ``perform_update``.
    An unsigned or badly signed manifest is refused outright.
    """
    fetcher = fetch_bytes if fetch_bytes is not None else _default_fetch_bytes
    streamer = fetch_stream if fetch_stream is not None else _default_fetch_stream
    base = f"{_RELEASES_DOWNLOAD}/v{version}"
    asset = asset_name(version, *current_platform())

    try:
        checksums_bytes = fetcher(f"{base}/checksums.txt")
        checksums = checksums_bytes.decode("utf-8")
    except Exception as exc:  # noqa: BLE001
        raise UpdateError(f"failed to fetch checksums.txt: {exc}") from exc

    expected = _parse_checksums(checksums, asset)
    if expected is None:
        raise UpdateError(f"no checksum entry for {asset}")

    try:
        signature = fetcher(f"{base}/checksums.txt.minisig")
    except (OSError, ValueError) as exc:
        raise UpdateError(f"failed to fetch checksums.txt.minisig signature: {exc}") from exc
    _verify_checksums_signature(checksums_bytes, signature)

    dest_dir = Path(dest_dir)
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest = dest_dir / asset
    tmp_path: Path | None = None
    published = False
    total = 0
    try:
        with streamer(f"{base}/{asset}") as source:
            _check_content_length(source, MAX_ARCHIVE_BYTES, f"download of {asset}")
            with tempfile.NamedTemporaryFile(
                mode="wb",
                dir=dest_dir,
                prefix=f".{asset}.",
                suffix=".part",
                delete=False,
            ) as out:
                tmp_path = Path(out.name)
                while chunk := source.read(_CHUNK_SIZE):
                    total += len(chunk)
                    if total > MAX_ARCHIVE_BYTES:
                        raise UpdateError(
                            f"download of {asset} exceeds {MAX_ARCHIVE_BYTES} bytes; refusing it"
                        )
                    out.write(chunk)
        if not verify_checksum(tmp_path, expected):
            raise UpdateError(f"checksum mismatch for {asset}")
        os.replace(tmp_path, dest)
        published = True
    except UpdateError:
        raise
    except Exception as exc:  # noqa: BLE001
        raise UpdateError(f"failed to fetch {asset}: {exc}") from exc
    finally:
        if tmp_path is not None and not published:
            tmp_path.unlink(missing_ok=True)
    return dest, expected


def auto_update_enabled(no_update: bool) -> bool:
    """Return whether auto-update is enabled by the flag/env opt-outs."""
    if no_update:
        return False
    # Imported here, not at module load: ``--version`` and ``--help`` must not
    # pull the core domain layer in (test_startup_perf).
    from agentic_odi_core import settings  # noqa: PLC0415

    return not settings.no_update()


def maybe_auto_update(*, no_update: bool, now: float) -> str | None:
    """Best-effort background update; never raises, returns new version or None.

    The opt-out is resolved before the best-effort block below: a malformed
    ``AGENTIC_ODI_NO_UPDATE`` must reach the caller as a
    :class:`~agentic_odi_core.errors.ConfigurationError`, not be swallowed here
    and read as "updates off".
    """
    enabled = auto_update_enabled(no_update)
    try:
        if not enabled:
            return None
        root = paths.install_root()
        if not paths.is_frozen():
            return None
        if not paths.is_writable_dir(root):
            return None
        if (root / ".update.lock").exists():
            return None
        state = paths.state_file()
        if not should_check(state, now):
            return None
        record_check(state, now)
        version = latest_release(__version__)
        if version is None:
            return None
        with tempfile.TemporaryDirectory(prefix="odi-update-") as tmp:
            archive, digest = download(version, Path(tmp))
            perform_update(version, archive, digest, root)
        return version
    except Exception:  # noqa: BLE001
        return None
