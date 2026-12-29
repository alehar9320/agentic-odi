"""The installer's signature knobs have one name and one pinned key.

`scripts/install.sh` is the only reader of these two environment variables, so
nothing in Python can import them. Declaring them in
``agentic_odi_core.settings`` only helps if something checks that the shell
still spells them the same way — that check is this test, which is also what
makes the declarations read.
"""

from __future__ import annotations

import base64
import json
import re
from pathlib import Path

from agentic_odi_core import settings

ROOT = Path(__file__).resolve().parents[2]
INSTALL_SH = ROOT / "scripts/install.sh"
TAURI_CONF = ROOT / "apps/studio/src-tauri/tauri.conf.json"


def _installer() -> str:
    return INSTALL_SH.read_text(encoding="utf-8")


def test_the_installer_reads_the_declared_strict_mode_name() -> None:
    assert re.search(
        r"\$\{" + re.escape(settings.REQUIRE_SIGNATURE_ENV) + r"[:}-]",
        _installer(),
    )


def test_the_installer_reads_the_declared_minisign_name() -> None:
    assert re.search(
        r"\$\{" + re.escape(settings.MINISIGN_ENV) + r"[:}-]",
        _installer(),
    )


def test_the_installer_pubkey_equals_the_tauri_updater_pin() -> None:
    match = re.search(r'^UPDATE_PUBKEY="([^"]+)"', _installer(), re.MULTILINE)
    assert match, "scripts/install.sh no longer pins UPDATE_PUBKEY"
    pinned = match.group(1)

    # tauri.conf.json holds the whole minisign public-key file, base64-wrapped:
    # an untrusted-comment line, then the key line this installer pins.
    encoded = json.loads(TAURI_CONF.read_text(encoding="utf-8"))["plugins"]["updater"]["pubkey"]
    decoded = base64.b64decode(encoded).decode("utf-8")
    key_lines = [
        line.strip()
        for line in decoded.splitlines()
        if line.strip() and not line.startswith("untrusted comment")
    ]
    assert key_lines == [pinned]
    decoded_key = base64.b64decode(pinned)
    assert len(decoded_key) == 42
    assert decoded_key[:2] in (b"Ed", b"ED")
