import hashlib
import io
import json

import pytest
from agentic_odi_cli import update


def test_should_check_within_and_after_interval(tmp_path):
    state = tmp_path / "update.json"
    assert update.should_check(state, now=1000.0) is True
    update.record_check(state, now=1000.0)
    assert update.should_check(state, now=1000.0 + 100) is False
    assert update.should_check(state, now=1000.0 + update.CHECK_INTERVAL_SECONDS + 1) is True
    assert json.loads(state.read_text())["last_check"] == 1000.0


def test_latest_release_offline_returns_none():
    def boom(_url):
        raise OSError("network down")

    assert update.latest_release("0.1.0", fetch=boom) is None


def test_latest_release_returns_none_when_current():
    payload = json.dumps({"tag_name": "v0.1.0"})
    assert update.latest_release("0.1.0", fetch=lambda _u: payload) is None


def test_latest_release_returns_newer():
    payload = json.dumps({"tag_name": "v0.2.0"})
    assert update.latest_release("0.1.0", fetch=lambda _u: payload) == "0.2.0"


def test_auto_update_enabled_matrix(monkeypatch):
    assert update.auto_update_enabled(no_update=False) is True
    assert update.auto_update_enabled(no_update=True) is False
    monkeypatch.setenv("AGENTIC_ODI_NO_UPDATE", "1")
    assert update.auto_update_enabled(no_update=False) is False
    monkeypatch.setenv("AGENTIC_ODI_NO_UPDATE", "0")
    assert update.auto_update_enabled(no_update=False) is True


def test_maybe_auto_update_disabled_is_noop(tmp_path, monkeypatch):
    monkeypatch.setenv("AGENTIC_ODI_INSTALL_DIR", str(tmp_path / "install"))
    assert update.maybe_auto_update(no_update=True, now=1000.0) is None


def test_a_malformed_no_update_is_never_read_as_disabled(monkeypatch):
    from agentic_odi_core.errors import ConfigurationError

    monkeypatch.setenv("AGENTIC_ODI_NO_UPDATE", "maybe")

    with pytest.raises(ConfigurationError) as exc_info:
        update.maybe_auto_update(no_update=False, now=1000.0)

    assert "AGENTIC_ODI_NO_UPDATE" in str(exc_info.value)


def test_the_startup_check_reports_a_malformed_no_update(monkeypatch, caplog):
    from agentic_odi_cli import cli

    monkeypatch.setenv("AGENTIC_ODI_NO_UPDATE", "maybe")

    with caplog.at_level("WARNING"):
        cli._startup_auto_update(no_update=False)

    assert "AGENTIC_ODI_NO_UPDATE" in caplog.text


def test_the_startup_check_treats_zero_as_updates_enabled(monkeypatch, tmp_path, caplog):
    from agentic_odi_cli import cli

    checked: list[str] = []
    monkeypatch.setenv("AGENTIC_ODI_NO_UPDATE", "0")
    monkeypatch.setattr(update.paths, "install_root", lambda: tmp_path)
    monkeypatch.setattr(update.paths, "is_frozen", lambda: True)
    monkeypatch.setattr(update.paths, "is_writable_dir", lambda _p: True)
    monkeypatch.setattr(update.paths, "state_file", lambda: tmp_path / "update.json")
    monkeypatch.setattr(update, "latest_release", lambda current: checked.append(current) or None)

    with caplog.at_level("WARNING"):
        cli._startup_auto_update(no_update=False)

    assert len(checked) == 1
    assert caplog.text == ""


def _signing_material():
    """A throwaway minisign-format keypair: (pubkey blob, ED signer)."""
    import base64

    from cryptography.hazmat.primitives import serialization
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

    key = Ed25519PrivateKey.generate()
    pub = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    key_id = b"testkey!"
    blob = base64.b64encode(b"Ed" + key_id + pub).decode()
    pubkey_text = f"untrusted comment: test updater key\n{blob}\n"

    def sign(data: bytes) -> bytes:
        sig = key.sign(hashlib.blake2b(data, digest_size=64).digest())
        payload = base64.b64encode(b"ED" + key_id + sig).decode()
        return f"untrusted comment: signature from test key\n{payload}\n".encode()

    return pubkey_text, sign


def test_download_writes_and_verifies(tmp_path, monkeypatch):
    version = "0.2.0"
    asset = update.asset_name(version, *update.current_platform())
    payload = b"fake-archive-bytes"
    digest = hashlib.sha256(payload).hexdigest()
    checksums = f"{digest}  {asset}\n{'0' * 64}  something-else.tar.gz\n"
    requested: list[str] = []
    pubkey_text, sign = _signing_material()
    monkeypatch.setattr(update, "UPDATE_SIGNING_PUBKEY", pubkey_text)

    def fetch_bytes(url: str) -> bytes:
        requested.append(url)
        if url.endswith("checksums.txt.minisig"):
            return sign(checksums.encode("utf-8"))
        return checksums.encode("utf-8")

    def fetch_stream(url: str) -> io.BytesIO:
        requested.append(url)
        return io.BytesIO(payload)

    dest = tmp_path / "downloads"
    archive, expected = update.download(
        version, dest, fetch_bytes=fetch_bytes, fetch_stream=fetch_stream
    )

    assert archive == dest / asset
    assert archive.read_bytes() == payload
    assert expected == digest
    assert list(dest.iterdir()) == [archive]
    assert any(url.endswith("checksums.txt") for url in requested)
    assert any(url.endswith(asset) for url in requested)


def test_download_raises_on_checksum_mismatch(tmp_path, monkeypatch):
    version = "0.2.0"
    asset = update.asset_name(version, *update.current_platform())
    checksums = f"{'0' * 64}  {asset}\n"
    pubkey_text, sign = _signing_material()
    monkeypatch.setattr(update, "UPDATE_SIGNING_PUBKEY", pubkey_text)

    def fetch_bytes(url: str) -> bytes:
        if url.endswith("checksums.txt.minisig"):
            return sign(checksums.encode("utf-8"))
        return checksums.encode("utf-8")

    download_dir = tmp_path / "downloads"
    with pytest.raises(update.UpdateError, match="checksum mismatch"):
        update.download(
            version,
            download_dir,
            fetch_bytes=fetch_bytes,
            fetch_stream=lambda url: io.BytesIO(b"fake-archive-bytes"),
        )
    assert not (download_dir / asset).exists()
    assert list(download_dir.iterdir()) == []
