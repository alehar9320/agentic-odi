"""The desktop docs stay in sync with the Tauri config.

The window size and bundle formats documented in `docs/living-studio.md` must
match `apps/studio/src-tauri/tauri.conf.json`, which is the source of truth.
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "apps/studio/src-tauri/tauri.conf.json"
DOC = ROOT / "docs/living-studio.md"

TARGET_FORMAT = {
    "deb": ".deb",
    "appimage": "AppImage",
    "nsis": ".exe",
    "dmg": ".dmg",
    "app": ".app",
}


def test_window_size_and_bundle_formats_match_the_tauri_config() -> None:
    config = json.loads(CONFIG.read_text(encoding="utf-8"))
    doc = DOC.read_text(encoding="utf-8")
    window = config["app"]["windows"][0]
    assert window["label"] == "main"
    size = f'{window["width"]} × {window["height"]}'
    assert size in doc
    assert "1100 × 760" not in doc
    targets = config["bundle"]["targets"]
    for target in targets:
        assert target in TARGET_FORMAT
        assert TARGET_FORMAT[target] in doc, target
    assert ".msi" not in doc
