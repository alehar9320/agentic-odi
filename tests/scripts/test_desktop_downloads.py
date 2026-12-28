"""Tests for scripts/desktop_downloads.py.

The README block and the landing page's desktop links both come from
``website/content/desktop_downloads.json``. These tests pin the selection rules,
the missing-platform note, the staleness checks, and that the committed
repository is in sync.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

import scripts.desktop_downloads as desktop_downloads

ROOT = Path(__file__).resolve().parents[2]

DEB = "Living.Studio_0.16.0_amd64.deb"
APPIMAGE = "Living.Studio_0.16.0_amd64.AppImage"
CLI_ASSETS = [
    "odi_0.16.0_linux_x86_64.tar.gz",
    "odi_0.16.0_macos_arm64.tar.gz",
    "odi_0.16.0_windows_x86_64.zip",
]


def _write_snapshot(root: Path, version: object, assets: object) -> None:
    path = root / "website" / "content" / "desktop_downloads.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"version": version, "assets": assets}), encoding="utf-8")


def _write_manifest(root: Path, version: str) -> None:
    (root / ".release-please-manifest.json").write_text(
        json.dumps({".": version}), encoding="utf-8"
    )


def test_current_snapshot_selects_the_published_linux_builds() -> None:
    result = desktop_downloads.select_desktop_downloads(
        "0.16.0", [DEB, f"{DEB}.sig", APPIMAGE, f"{APPIMAGE}.sig", *CLI_ASSETS]
    )

    assert [entry["key"] for entry in result["entries"]] == [
        "linux-deb",
        "linux-appimage",
    ]
    assert [entry["url"] for entry in result["entries"]] == [
        f"https://github.com/alehar9320/agentic-odi/releases/download/v0.16.0/{DEB}",
        f"https://github.com/alehar9320/agentic-odi/releases/download/v0.16.0/{APPIMAGE}",
    ]
    assert [entry["label"] for entry in result["entries"]] == [
        "Linux (.deb)",
        "Linux (.AppImage)",
    ]
    assert result["missing_platforms"] == ["macOS", "Windows"]
    assert result["missing_note"] == (
        "macOS and Windows desktop builds are not published for v0.16.0 yet."
    )


def test_all_four_platforms_are_ordered_deb_appimage_dmg_exe() -> None:
    result = desktop_downloads.select_desktop_downloads(
        "0.16.0",
        [
            "app_0.16.0_x64-setup.exe",
            "app_0.16.0_aarch64.dmg",
            "app_0.16.0_amd64.AppImage",
            "app_0.16.0_amd64.deb",
        ],
    )

    assert [entry["key"] for entry in result["entries"]] == [
        "linux-deb",
        "linux-appimage",
        "macos-dmg",
        "windows-exe",
    ]
    assert result["missing_platforms"] == []
    assert result["missing_note"] is None


@pytest.mark.parametrize(
    "windows_assets",
    [
        ["app_0.16.0_x64.msi", "app_0.16.0_x64-setup.exe"],
        ["app_0.16.0_aarch64.msi", "app_0.16.0_x64-setup.exe"],
    ],
    ids=["exe-before-msi", "msi-before-exe"],
)
def test_msi_is_ignored_when_an_exe_exists(windows_assets: list[str]) -> None:
    result = desktop_downloads.select_desktop_downloads(
        "0.16.0",
        [*windows_assets, "app_0.16.0_amd64.deb"],
    )

    windows = [entry for entry in result["entries"] if entry["platform"] == "Windows"]
    assert [entry["key"] for entry in windows] == ["windows-exe"]
    assert windows[0]["asset"] == "app_0.16.0_x64-setup.exe"


def test_msi_is_used_when_it_is_the_only_windows_asset() -> None:
    result = desktop_downloads.select_desktop_downloads(
        "0.16.0", ["app_0.16.0_x64.msi", "app_0.16.0_amd64.deb"]
    )

    windows = [entry for entry in result["entries"] if entry["platform"] == "Windows"]
    assert [entry["key"] for entry in windows] == ["windows-msi"]
    assert windows[0]["label"] == "Windows (.msi)"


def test_version_mismatch_names_both_versions(tmp_path: Path) -> None:
    _write_snapshot(tmp_path, "0.15.0", [DEB, APPIMAGE])
    _write_manifest(tmp_path, "0.16.0")

    problems = desktop_downloads.check_snapshot(tmp_path)

    assert problems
    assert "0.15.0" in problems[0]
    assert "0.16.0" in problems[0]


def test_snapshot_rejects_assets_from_another_version(tmp_path: Path) -> None:
    _write_snapshot(tmp_path, "0.16.0", ["Living.Studio_0.15.0_amd64.deb"])
    _write_manifest(tmp_path, "0.16.0")

    problems = desktop_downloads.check_snapshot(tmp_path)

    assert any("0.15.0" in problem for problem in problems)


def test_zero_desktop_assets_reports_every_platform_missing() -> None:
    result = desktop_downloads.select_desktop_downloads("0.16.0", CLI_ASSETS)

    assert result["entries"] == []
    assert result["missing_platforms"] == ["Linux", "macOS", "Windows"]
    assert result["missing_note"] == ("Desktop builds are not published for v0.16.0 yet.")
    assert "No desktop builds are published for v0.16.0 yet." in (
        desktop_downloads.render_readme_block(result, "0.16.0")
    )


def test_check_snapshot_reports_a_missing_file_instead_of_raising(
    tmp_path: Path,
) -> None:
    problems = desktop_downloads.check_snapshot(tmp_path)

    assert problems
    assert "desktop_downloads.json" in problems[0]


@pytest.mark.parametrize(
    "manifest_body",
    [
        None,
        "{not json",
        json.dumps(["0.16.0"]),
        json.dumps({"other": "0.16.0"}),
        json.dumps({".": ""}),
    ],
    ids=["missing", "invalid-json", "non-object", "missing-dot-key", "empty-version"],
)
def test_check_snapshot_reports_unusable_manifest_instead_of_skipping(
    tmp_path: Path, manifest_body: str | None
) -> None:
    _write_snapshot(tmp_path, "0.16.0", [DEB, APPIMAGE])
    if manifest_body is not None:
        (tmp_path / ".release-please-manifest.json").write_text(manifest_body, encoding="utf-8")

    problems = desktop_downloads.check_snapshot(tmp_path)

    assert problems
    assert any(".release-please-manifest.json" in problem for problem in problems)


def test_load_snapshot_exits_with_a_message_when_invalid(tmp_path: Path) -> None:
    _write_snapshot(tmp_path, 16, [DEB])

    with pytest.raises(SystemExit, match="version"):
        desktop_downloads.load_snapshot(tmp_path)


def test_committed_snapshot_and_readme_are_in_sync() -> None:
    assert desktop_downloads.check_snapshot(ROOT) == []
    assert desktop_downloads.check_readme(ROOT) == []


def test_readme_block_is_exactly_the_rendered_block() -> None:
    version, assets = desktop_downloads._read_snapshot(ROOT)
    expected = desktop_downloads.render_readme_block(
        desktop_downloads.select_desktop_downloads(version, assets), version
    )
    readme = (ROOT / "README.md").read_text(encoding="utf-8")

    start = readme.index(desktop_downloads.README_BEGIN)
    end = readme.index(desktop_downloads.README_END)

    assert readme[start + len(desktop_downloads.README_BEGIN) : end].strip() == (expected.strip())


def test_readme_check_flags_a_dead_desktop_badge(tmp_path: Path) -> None:
    _write_snapshot(tmp_path, "0.16.0", [DEB, APPIMAGE])
    readme = tmp_path / "README.md"
    version, assets = "0.16.0", [DEB, APPIMAGE]
    block = desktop_downloads.render_readme_block(
        desktop_downloads.select_desktop_downloads(version, assets), version
    )
    readme.write_text(
        f"{desktop_downloads.README_BEGIN}\n{block}\n{desktop_downloads.README_END}\n"
        "[Download macOS](https://github.com/alehar9320/agentic-odi/releases/"
        "latest/download/Living.Studio_latest_x86_64.dmg)\n",
        encoding="utf-8",
    )

    problems = desktop_downloads.check_readme(tmp_path)

    assert any(".dmg" in problem for problem in problems)


def test_readme_check_allows_snapshot_listed_dmg_and_rejects_unlisted_dmg(
    tmp_path: Path,
) -> None:
    dmg = "Living.Studio_0.16.0_aarch64.dmg"
    _write_snapshot(tmp_path, "0.16.0", [DEB, dmg])
    _write_manifest(tmp_path, "0.16.0")
    readme = tmp_path / "README.md"
    readme.write_text(
        f"{desktop_downloads.README_BEGIN}\nstale\n{desktop_downloads.README_END}\n",
        encoding="utf-8",
    )

    desktop_downloads.write_readme(tmp_path)
    assert desktop_downloads.check_snapshot(tmp_path) == []
    assert desktop_downloads.check_readme(tmp_path) == []

    # Adding an unlisted .exe or latest/download link outside the block still fails.
    readme.write_text(
        readme.read_text(encoding="utf-8")
        + "[Windows](https://github.com/alehar9320/agentic-odi/releases/download/v0.16.0/"
        "Living.Studio_0.16.0_x64-setup.exe)\n",
        encoding="utf-8",
    )
    problems = desktop_downloads.check_readme(tmp_path)
    assert any("x64-setup.exe" in problem for problem in problems)


def test_prepare_snapshot_advances_bumped_release_without_unpublished_assets(
    tmp_path: Path,
) -> None:
    _write_snapshot(tmp_path, "0.16.0", [DEB, APPIMAGE])
    _write_manifest(tmp_path, "0.17.0")
    readme = tmp_path / "README.md"
    readme.write_text(
        f"{desktop_downloads.README_BEGIN}\nstale\n{desktop_downloads.README_END}\n",
        encoding="utf-8",
    )

    assert desktop_downloads.check_snapshot(tmp_path) != []
    assert desktop_downloads.prepare_snapshot(tmp_path) is True
    assert desktop_downloads.check_snapshot(tmp_path) == []
    assert desktop_downloads.check_readme(tmp_path) == []

    snapshot = json.loads(
        (tmp_path / "website" / "content" / "desktop_downloads.json").read_text(encoding="utf-8")
    )
    assert snapshot == {"version": "0.17.0", "assets": []}
    assert "No desktop builds are published for v0.17.0 yet." in readme.read_text(encoding="utf-8")

    # Running prepare again when version already matches preserves committed assets.
    _write_snapshot(tmp_path, "0.17.0", ["Living.Studio_0.17.0_amd64.deb"])
    desktop_downloads.write_readme(tmp_path)
    assert desktop_downloads.prepare_snapshot(tmp_path) is False
    preserved = json.loads(
        (tmp_path / "website" / "content" / "desktop_downloads.json").read_text(encoding="utf-8")
    )
    assert preserved["assets"] == ["Living.Studio_0.17.0_amd64.deb"]


def test_write_readme_is_idempotent(tmp_path: Path) -> None:
    _write_snapshot(tmp_path, "0.16.0", [DEB, APPIMAGE])
    _write_manifest(tmp_path, "0.16.0")
    readme = tmp_path / "README.md"
    readme.write_text(
        f"{desktop_downloads.README_BEGIN}\nstale\n{desktop_downloads.README_END}\n",
        encoding="utf-8",
    )

    desktop_downloads.write_readme(tmp_path)
    once = readme.read_text(encoding="utf-8")
    desktop_downloads.write_readme(tmp_path)

    assert readme.read_text(encoding="utf-8") == once
    assert "stale" not in once
    assert desktop_downloads.check_readme(tmp_path) == []


def test_cli_check_exits_zero_on_the_repository() -> None:
    completed = subprocess.run(
        [sys.executable, "scripts/desktop_downloads.py", "--check"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )

    assert completed.returncode == 0, completed.stderr
    assert "desktop downloads up to date" in completed.stdout
