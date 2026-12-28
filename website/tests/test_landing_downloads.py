"""The landing page's desktop downloads are the ones a release published.

Hand-written badges pointed at macOS and Windows builds that never existed, so
every download on the page returned 404. These tests pin the page to the
committed snapshot in ``website/content/desktop_downloads.json`` and fail on any
link to a desktop asset no release carries.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import build_site
from site_support import read_page

ROOT = Path(__file__).resolve().parents[2]
SNAPSHOT = ROOT / "website" / "content" / "desktop_downloads.json"
VERSION = json.loads(SNAPSHOT.read_text(encoding="utf-8"))["version"]
LANDING = read_page("index.html")


def test_landing_page_links_the_published_linux_builds() -> None:
    for asset in ("Living.Studio_0.16.0_amd64.deb", "Living.Studio_0.16.0_amd64.AppImage"):
        url = (
            "https://github.com/alehar9320/agentic-odi/releases/download/"
            f"v{VERSION}/{asset}"
        )
        assert url in LANDING


def test_landing_page_says_which_platforms_are_missing() -> None:
    assert (
        f"macOS and Windows desktop builds are not published for v{VERSION} yet."
        in LANDING
    )


def test_landing_page_has_no_dead_desktop_link() -> None:
    dead = re.findall(
        r"https://\S*?(?:"
        r"(?:Living\.Studio_|Living%20Studio_)\S*?\.(?:dmg|exe|msi)"
        r"|releases/latest/download/\S*?\.(?:dmg|exe|msi|AppImage|deb)"
        r")",
        LANDING,
    )

    assert dead == []


def test_committed_pages_still_match_a_fresh_build() -> None:
    assert build_site.check_committed() > 0
