"""The landing page's desktop downloads are the ones a release published.

Hand-written badges pointed at macOS and Windows builds that never existed, so
every download on the page returned 404. These tests pin the page to the
committed snapshot in ``website/content/desktop_downloads.json`` and fail on any
link to a desktop asset no release carries.
"""

from __future__ import annotations

import json
from pathlib import Path

import build_site
import desktop_downloads
import pytest
from site_support import read_page

ROOT = Path(__file__).resolve().parents[2]
LANDING = read_page("index.html")
SELECTED = desktop_downloads.load_snapshot(ROOT)


def test_landing_page_links_the_snapshot_builds() -> None:
    for entry in SELECTED["entries"]:
        assert entry["url"] in LANDING
        assert entry["label"] in LANDING


def test_landing_page_says_which_platforms_are_missing() -> None:
    note = SELECTED["missing_note"]
    if note is not None:
        assert note in LANDING
    else:
        assert "desktop builds are not published for" not in LANDING


def test_landing_page_has_no_dead_desktop_link() -> None:
    assert desktop_downloads.dead_desktop_links(LANDING, SELECTED) == []


def test_dead_desktop_links_allows_snapshot_platforms_and_rejects_latest_download() -> None:
    selected = desktop_downloads.select_desktop_downloads(
        "0.17.0",
        ["Living.Studio_0.17.0_aarch64.dmg", "Living.Studio_0.17.0_amd64.deb"],
    )
    valid_dmg = selected["entries"][1]["url"]
    latest_dmg = (
        "https://github.com/alehar9320/agentic-odi/releases/latest/download/"
        "Living.Studio_latest_x86_64.dmg"
    )
    unlisted_exe = (
        "https://github.com/alehar9320/agentic-odi/releases/download/v0.17.0/"
        "Living.Studio_0.17.0_x64-setup.exe"
    )
    html = f'<a href="{valid_dmg}">macOS</a><a href="{latest_dmg}">bad1</a><a href="{unlisted_exe}">bad2</a>'

    assert desktop_downloads.dead_desktop_links(html, selected) == [latest_dmg, unlisted_exe]


@pytest.mark.parametrize(
    "payload",
    [
        None,
        json.dumps({"assets": []}),
        json.dumps({"version": "0.17.0"}),
        json.dumps({"version": "", "assets": []}),
    ],
    ids=["missing-file", "missing-version", "missing-assets", "empty-version"],
)
def test_build_site_rejects_missing_or_incomplete_snapshot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, payload: str | None
) -> None:
    if payload is not None:
        snapshot = tmp_path / "website" / "content" / "desktop_downloads.json"
        snapshot.parent.mkdir(parents=True, exist_ok=True)
        snapshot.write_text(payload, encoding="utf-8")
    monkeypatch.setattr(build_site, "ROOT", tmp_path)

    with pytest.raises(SystemExit):
        build_site._with_desktop_downloads({"run": {}})


def test_committed_pages_still_match_a_fresh_build() -> None:
    assert build_site.check_committed() > 0
