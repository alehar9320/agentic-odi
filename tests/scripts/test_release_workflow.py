"""The release workflows must be wired so assets actually get attached.

Regression guard. The workflows used to trigger only on `push: tags: [v*]`, but
release-please creates the tag with the repository `GITHUB_TOKEN`, and GitHub
does not start workflow runs for events that token produces. The workflows never
fired, every release shipped with zero assets, and `install.sh` /
`checksums.txt` returned 404. These checks assert the trigger and wiring that
make asset attachment independent of who created the tag.
"""

from __future__ import annotations

import re
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
RELEASE = ROOT / ".github" / "workflows" / "release.yml"
TAURI = ROOT / ".github" / "workflows" / "tauri-release.yml"
BUILD_BINARY = ROOT / "scripts" / "build_binary.sh"

RELEASE_PLEASE_WORKFLOW = '"release-please"'
RESOLVED_TAG = "${{ needs.resolve.outputs.tag }}"


def _normalized(path: Path) -> str:
    """File text with comments dropped and whitespace collapsed to one line."""
    lines = [
        line
        for line in path.read_text(encoding="utf-8").splitlines()
        if not line.lstrip().startswith("#")
    ]
    return re.sub(r"\s+", " ", " ".join(lines))


@pytest.mark.parametrize("path", [RELEASE, TAURI], ids=["release", "tauri-release"])
def test_assets_are_not_only_attached_on_a_tag_push(path: Path) -> None:
    """A `push: tags` trigger never fires for a release-please tag."""
    text = _normalized(path)
    assert "workflow_run:" in text, "must also run after release-please completes"
    assert RELEASE_PLEASE_WORKFLOW in text, "must chain off the release-please workflow"
    assert "workflow_dispatch:" in text, "must offer a manual self-heal path"


@pytest.mark.parametrize("path", [RELEASE, TAURI], ids=["release", "tauri-release"])
def test_the_tag_is_resolved_before_building(path: Path) -> None:
    text = _normalized(path)
    assert "scripts/release_assets.py" in text, "must gate on missing assets"
    assert "needs: resolve" in text or "needs: [resolve" in text


@pytest.mark.parametrize("path", [RELEASE, TAURI], ids=["release", "tauri-release"])
def test_builds_check_out_the_resolved_tag(path: Path) -> None:
    """On workflow_run/workflow_dispatch the default ref is main, not the tag."""
    text = _normalized(path)
    assert f"ref: {RESOLVED_TAG}" in text


def test_cli_assets_are_attached_to_the_resolved_tag() -> None:
    text = _normalized(RELEASE)
    # Every upload step must name the tag; without it an upload would land on
    # the default branch's release instead of the one being repaired.
    uploads = text.count("softprops/action-gh-release")
    assert uploads >= 3
    assert text.count(f"tag_name: {RESOLVED_TAG}") == uploads


def test_desktop_bundles_are_attached_to_the_resolved_tag() -> None:
    text = _normalized(TAURI)
    assert f"tagName: {RESOLVED_TAG}" in text


def test_release_matrix_uses_known_runner_labels() -> None:
    """Retired labels queue forever instead of failing, so pin the live set."""
    text = _normalized(RELEASE)
    assert "macos-13" not in text, "macos-13 retired on 2025-12-04; jobs queue forever"
    runners = set(re.findall(r"runner: (\S+)", text))
    assert runners == {
        "ubuntu-latest",
        "ubuntu-24.04-arm",
        "macos-14",
        "macos-15-intel",
        "windows-latest",
    }, f"unexpected runner labels: {sorted(runners)}"


def test_macos_x86_64_builds_on_the_last_intel_runner() -> None:
    """`macos-15-intel` is GitHub's x86_64 macOS image, supported to Aug 2027."""
    text = _normalized(RELEASE)
    assert "runner: macos-15-intel target: macos_x86_64" in text


def test_tarballs_carry_an_odi_directory_and_the_installer_flattens_it() -> None:
    build = (ROOT / "scripts" / "build_binary.sh").read_text(encoding="utf-8")
    install = (ROOT / "scripts" / "install.sh").read_text(encoding="utf-8")
    assert 'tar -C dist -czf "${ARCHIVE_NAME}.tar.gz" odi' in build
    # The wrapper is detected, not blindly stripped: `--strip-components=1`
    # drops the binary from a pre-change (flat) release.
    assert "--strip-components" not in install
    assert 'bundle="${unpack}/odi"' in install


def test_macos_bundles_are_ad_hoc_signed() -> None:
    build = (ROOT / "scripts" / "build_binary.sh").read_text(encoding="utf-8")
    assert "codesign --force --sign -" in build
    assert '"$TARGET" == macos*' in build


def test_installer_clears_the_macos_quarantine_flag() -> None:
    install = (ROOT / "scripts" / "install.sh").read_text(encoding="utf-8")
    assert "xattr -dr com.apple.quarantine" in install


def test_release_page_instructions_are_published() -> None:
    text = _normalized(RELEASE)
    assert "release_instructions.py" in text
    assert "release-instructions:" in text


@pytest.mark.parametrize("path", [RELEASE, TAURI], ids=["release", "tauri-release"])
def test_workflow_run_only_triggers_asset_builds_after_successful_release_please(
    path: Path,
) -> None:
    text = path.read_text(encoding="utf-8")
    resolve_block = text.split("\n  resolve:\n", 1)[1].split("\n    steps:\n", 1)[0]
    assert (
        "github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'success'"
        in resolve_block
    )


def test_tauri_verify_uses_the_resolved_tag() -> None:
    text = TAURI.read_text(encoding="utf-8")
    verify_block = text.split("\n  verify:\n", 1)[1]
    needs_line = next(
        line.strip() for line in verify_block.splitlines() if line.strip().startswith("needs:")
    )
    assert "resolve" in needs_line
    assert "build" in needs_line
    assert "TAG: ${{ needs.resolve.outputs.tag }}" in verify_block


def test_release_workflow_serializes_concurrent_runs() -> None:
    text = RELEASE.read_text(encoding="utf-8")
    header = text.split("\njobs:\n", 1)[0]
    assert "\nconcurrency:\n" in header
    concurrency_block = header.split("\nconcurrency:\n", 1)[1].split("\npermissions:\n", 1)[0]
    assert "cancel-in-progress: false" in concurrency_block


def test_release_build_step_explicitly_uses_bash() -> None:
    text = RELEASE.read_text(encoding="utf-8")
    build_job = text.split("\n  build:\n", 1)[1].split("\n  checksums:\n", 1)[0]
    build_step = build_job.split("- name: Build\n", 1)[1].split("- name: Write checksums\n", 1)[0]
    assert "shell: bash" in build_step


def test_build_binary_zips_windows_archive_with_python_stdlib(tmp_path: Path) -> None:
    script = BUILD_BINARY.read_text(encoding="utf-8")
    assert "zip -r" not in script
    assert "shutil.make_archive" in script

    match = re.search(r'python -c "([^"]+)"', script)
    assert match is not None, "expected inline python -c call using shutil.make_archive"
    code = match.group(1)

    bundle_dir = tmp_path / "dist" / "odi"
    bundle_dir.mkdir(parents=True)
    (bundle_dir / "odi.exe").write_bytes(b"mz")

    subprocess.run(
        [sys.executable, "-c", code, "odi_0.15.0_windows_x86_64"],
        cwd=tmp_path,
        check=True,
    )
    archive = tmp_path / "odi_0.15.0_windows_x86_64.zip"
    assert archive.is_file()
    with zipfile.ZipFile(archive) as zf:
        assert "odi.exe" in zf.namelist()
