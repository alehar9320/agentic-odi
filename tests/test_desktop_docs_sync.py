"""The desktop guide quotes the window size and bundle formats the shell builds.

`apps/studio/src-tauri/tauri.conf.json` is the truth: the window is 1100 x 700
and the bundle targets produce `.deb`/AppImage, `.app`/`.dmg`, and an NSIS
`.exe` (no MSI). A guide that promises a taller window or an installer the build
never emits sends people looking for a file that does not exist, so the two
files are pinned to each other here.
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
CONFIG = ROOT / "apps" / "studio" / "src-tauri" / "tauri.conf.json"
GUIDE = ROOT / "docs" / "living-studio.md"

ARTIFACT = {
    "deb": ".deb",
    "appimage": "AppImage",
    "nsis": ".exe",
    "dmg": ".dmg",
    "app": ".app",
}


def test_the_guide_quotes_the_configured_window_size() -> None:
    window = json.loads(CONFIG.read_text(encoding="utf-8"))["app"]["windows"][0]
    assert window["label"] == "main"
    guide = GUIDE.read_text(encoding="utf-8")
    assert f"{window['width']} × {window['height']}" in guide


def test_the_guide_names_only_the_bundles_the_config_builds() -> None:
    targets = json.loads(CONFIG.read_text(encoding="utf-8"))["bundle"]["targets"]
    guide = GUIDE.read_text(encoding="utf-8")
    for target in targets:
        assert target in ARTIFACT, f"unmapped bundle target {target!r}"
        assert ARTIFACT[target] in guide, f"{target} artifact missing from the guide"
    assert ".msi" not in guide
