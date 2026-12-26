"""The release workflows must be wired so assets actually get attached.

Regression guard. The workflows used to trigger only on `push: tags: [v*]`, but
release-please creates the tag with the repository `GITHUB_TOKEN`, and GitHub
does not start workflow runs for events that token produces. The workflows never
fired, every release shipped with zero assets, and `install.sh` /
`checksums.txt` returned 404. These checks assert the trigger and wiring that
make asset attachment independent of who created the tag.
"""

from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
import textwrap
import zipfile
from pathlib import Path

import pytest

import scripts.docs_index as docs_index

ROOT = Path(__file__).resolve().parents[2]
RELEASE = ROOT / ".github" / "workflows" / "release.yml"
TAURI = ROOT / ".github" / "workflows" / "tauri-release.yml"
BUILD_BINARY = ROOT / "scripts" / "build_binary.sh"

RELEASE_PLEASE_WORKFLOW = '"release-please"'
RESOLVED_TAG = "${{ needs.resolve.outputs.tag }}"

RELEASE_PLEASE = ROOT / ".github" / "workflows" / "release-please.yml"
REGENERATE_STEP = "Regenerate the versioned docs on the release PR"
REGENERATE_COMMIT = "chore: regenerate the versioned docs for this release"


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


# --- release-please keeps the generated docs in step with the version ---


def _step_script(name: str) -> str:
    """The dedented ``run:`` body of the step called `name` in release-please.yml."""
    text = RELEASE_PLEASE.read_text(encoding="utf-8")
    marker = f"      - name: {name}\n"
    assert marker in text, f"no step named {name!r}"
    body = text.split(marker, 1)[1].split("        run: |\n", 1)[1]
    kept: list[str] = []
    for line in body.splitlines(keepends=True):
        if line.strip() and not line.startswith("          "):
            break
        kept.append(line)
    return textwrap.dedent("".join(kept))


def test_the_release_pr_regenerates_the_generated_docs() -> None:
    """A release PR must repair its own stale README block, or it never merges.

    Bumping ``.release-please-manifest.json`` restyles the README's
    cli-downloads badges, so the ``docs`` job and the docs-index tests fail on
    every release PR until the generator runs there. Pin the regeneration and
    the two things that make it effective: it targets the release PR branch,
    and it pushes with the App token so CI re-runs on the fixed commit.
    """
    text = _normalized(RELEASE_PLEASE)
    assert "scripts/docs_index.py --write" in text, "must run the generator"
    assert "fromJSON(steps.release.outputs.prs)" in text, "must act on the release PR branch"
    assert "steps.release.outputs.prs_created == 'true'" in text, "must only run for a release PR"
    assert "steps.app-token.outputs.token" in text, "must push with the token that re-triggers CI"
    assert "git push" in text, "the regenerated block has to reach the PR"


def _release_repo(tmp_path: Path) -> tuple[Path, Path]:
    """A throwaway git repo with a bare origin, already released at 1.0.0."""
    repo = tmp_path / "repo"
    (repo / "scripts").mkdir(parents=True)
    shutil.copy2(ROOT / "scripts" / "docs_index.py", repo / "scripts" / "docs_index.py")
    (repo / "README.md").write_text(
        f"{docs_index.BEGIN.format(name='packages')}\n"
        "| Path | Distribution | Description |\n|---|---|---|\n"
        f"{docs_index.END.format(name='packages')}\n"
        f"{docs_index.BEGIN.format(name='cli-downloads')}\nplaceholder\n"
        f"{docs_index.END.format(name='cli-downloads')}\n",
        encoding="utf-8",
    )
    (repo / ".release-please-manifest.json").write_text('{ ".": "1.0.0" }\n', encoding="utf-8")
    docs_index.write(repo)

    origin = tmp_path / "origin.git"
    for args in (
        ["init", "--bare", "-b", "main", str(origin)],
        ["init", "-b", "release-please--branches--main"],
        ["config", "user.name", "release-please"],
        ["config", "user.email", "release-please@example.com"],
        ["add", "-A"],
        ["commit", "-m", "chore(main): release 1.0.0"],
        ["remote", "add", "origin", str(origin)],
        ["push", "-u", "origin", "HEAD"],
    ):
        subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)
    return repo, origin


def _run_regenerating_step(repo: Path) -> None:
    env = dict(os.environ, PATH=f"{Path(sys.executable).parent}{os.pathsep}{os.environ['PATH']}")
    subprocess.run(
        ["bash", "-c", _step_script(REGENERATE_STEP)],
        cwd=repo,
        check=True,
        capture_output=True,
        env=env,
    )


def test_the_regenerating_step_commits_the_release_version_and_pushes_it(
    tmp_path: Path,
) -> None:
    """Run the workflow's own script against a bumped release branch.

    release-please edits the manifest and nothing else, so the branch it hands
    over is stale by construction. The step must leave the branch clean (so
    ``docs_index.py --check`` and the docs-index tests pass), on the release
    version, and pushed, all without a human.
    """
    repo, origin = _release_repo(tmp_path)
    (repo / ".release-please-manifest.json").write_text('{ ".": "1.1.0" }\n', encoding="utf-8")
    subprocess.run(
        ["git", "commit", "-am", "chore(main): release 1.1.0"],
        cwd=repo,
        check=True,
        capture_output=True,
    )
    assert docs_index.check(repo) != [], "the bumped branch must start stale"
    assert "odi_1.0.0_linux_x86_64" in (repo / "README.md").read_text(encoding="utf-8")

    _run_regenerating_step(repo)

    assert docs_index.check(repo) == []
    readme = (repo / "README.md").read_text(encoding="utf-8")
    assert "odi_1.1.0_linux_x86_64.tar.gz" in readme
    assert "odi_1.0.0_" not in readme
    head = subprocess.run(
        ["git", "log", "-1", "--pretty=%s"], cwd=repo, check=True, capture_output=True, text=True
    ).stdout.strip()
    assert head == REGENERATE_COMMIT
    pushed = subprocess.run(
        ["git", "log", "-1", "--pretty=%s", "release-please--branches--main"],
        cwd=origin,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()
    assert pushed == REGENERATE_COMMIT, "the fix has to reach the PR branch"


def test_the_regenerating_step_is_a_no_op_when_the_branch_is_current(tmp_path: Path) -> None:
    """A second run must not add an empty commit to the release PR."""
    repo, _ = _release_repo(tmp_path)
    before = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=repo, check=True, capture_output=True, text=True
    ).stdout

    _run_regenerating_step(repo)

    after = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=repo, check=True, capture_output=True, text=True
    ).stdout
    assert after == before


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
