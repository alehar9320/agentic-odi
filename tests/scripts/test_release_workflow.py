"""The release workflows must be wired so assets actually get attached.

Regression guard. The workflows used to trigger only on `push: tags: [v*]`, but
release-please creates the tag with the repository `GITHUB_TOKEN`, and GitHub
does not start workflow runs for events that token produces. The workflows never
fired, every release shipped with zero assets, and `install.sh` /
`checksums.txt` returned 404. These checks assert the trigger and wiring that
make asset attachment independent of who created the tag.
"""

from __future__ import annotations

import json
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
TAURI_CONF = ROOT / "apps" / "studio" / "src-tauri" / "tauri.conf.json"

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


def test_tauri_preflight_requires_the_updater_signing_key() -> None:
    """A release must fail loudly without the key, not downgrade to unsigned."""
    text = TAURI.read_text(encoding="utf-8")
    preflight = text.split("\n  preflight:\n", 1)[1].split("\n  updater-proof:\n", 1)[0]
    assert "Require updater signing key" in preflight
    assert "TAURI_SIGNING_PRIVATE_KEY is required" in preflight
    assert "exit 1" in preflight
    assert "signed_updater" not in text
    assert "Drop updater artifacts when no signing key is configured" not in text


def test_tauri_macos_bundle_is_sealed_with_an_adhoc_identity_by_default() -> None:
    """Without a Developer ID secret the bundle is adhoc-sealed, never linker-only.

    A linker-signed-only bundle fails `codesign --verify` and Gatekeeper
    calls it "damaged". The env var APPLE_SIGNING_IDENTITY overwrites this
    config value in Tauri, so a future Developer ID build needs no edit.
    """
    conf = json.loads(TAURI_CONF.read_text(encoding="utf-8"))
    assert conf["bundle"]["macOS"]["signingIdentity"] == "-"
    # ...and the workflow still feeds the env override when a cert is present.
    assert "APPLE_SIGNING_IDENTITY" in TAURI.read_text(encoding="utf-8")


def test_tauri_csp_allows_the_users_own_loopback_model_on_any_port() -> None:
    """Desktop users point the model at Ollama/LM Studio on arbitrary ports."""
    conf = json.loads(TAURI_CONF.read_text(encoding="utf-8"))
    csp = conf["app"]["security"]["csp"]
    connect_src = next(d for d in csp.split(";") if d.strip().startswith("connect-src"))
    assert "http://localhost:*" in connect_src
    assert "http://127.0.0.1:*" in connect_src


# GitHub retires GitHub-hosted runner images, and a workflow that names a retired
# one is not failed — the job is cancelled about a second after it starts. A
# cancelled matrix leg leaves its archive off the release, and because
# `checksums` needs `build`, it silently skips `checksums.txt` too. `macos-14`
# was retired, which is why v0.16.0 shipped without `odi_*_macos_arm64.tar.gz`,
# without `checksums.txt`, and without the Universal `.dmg` (tauri-release.yml
# pinned the same image for its arm64 build and its sidecar proof).
RELEASE_WORKFLOWS = (RELEASE, TAURI)
SUPPORTED_RUNNERS = {
    "ubuntu-latest",
    "ubuntu-22.04",
    "ubuntu-24.04",
    "ubuntu-24.04-arm",
    "macos-15",
    "macos-15-intel",
    "windows-latest",
}
RETIRED_RUNNERS = {"macos-13", "macos-14"}

RUNNER_PATTERNS = (
    re.compile(r"^\s*runs-on:\s*(\S+)\s*$", re.MULTILINE),
    re.compile(r"^\s*runner:\s*(\S+)\s*$", re.MULTILINE),
    re.compile(r"^\s*-?\s*platform:\s*(\S+)\s*$", re.MULTILINE),
)


def _runner_labels(path: Path) -> set[str]:
    """Literal runner labels a workflow names, ignoring `${{ }}` expressions."""
    text = path.read_text(encoding="utf-8")
    labels: set[str] = set()
    for pattern in RUNNER_PATTERNS:
        labels.update(label for label in pattern.findall(text) if "${{" not in label)
    return labels


@pytest.mark.parametrize("path", RELEASE_WORKFLOWS, ids=["release", "tauri-release"])
def test_no_release_job_targets_a_retired_runner_image(path: Path) -> None:
    retired = _runner_labels(path) & RETIRED_RUNNERS
    assert not retired, (
        f"{path.name} targets retired GitHub-hosted runner(s) {sorted(retired)}. "
        "GitHub cancels those jobs immediately, so the asset they build never "
        "reaches the release and `checksums` skips `checksums.txt`. Use the "
        "current image (e.g. `macos-15` for arm64, `macos-15-intel` for x86_64)."
    )


@pytest.mark.parametrize("path", RELEASE_WORKFLOWS, ids=["release", "tauri-release"])
def test_every_release_runner_label_is_supported(path: Path) -> None:
    unknown = _runner_labels(path) - SUPPORTED_RUNNERS
    assert not unknown, (
        f"{path.name} names runner label(s) {sorted(unknown)} that are not in "
        "SUPPORTED_RUNNERS. Confirm GitHub still hosts the image, then add it here."
    )


def test_the_cli_matrix_builds_macos_arm64_on_a_supported_runner() -> None:
    """The arm64 leg is the one that silently disappeared from the release."""
    matrix = RELEASE.read_text(encoding="utf-8").split("\n        include:\n", 1)[1]
    legs = [
        dict(re.findall(r"(os|runner|target):\s*(\S+)", block))
        for block in matrix.split("\n          - ")[1:]
    ]
    arm64 = [leg for leg in legs if leg.get("target") == "macos_arm64"]
    assert arm64, "release.yml must build a macos_arm64 CLI archive"
    assert arm64[0]["runner"] in SUPPORTED_RUNNERS - RETIRED_RUNNERS
