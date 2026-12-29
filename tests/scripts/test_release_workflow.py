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
import os
import re
import shutil
import subprocess
import sys
import textwrap
import zipfile
from pathlib import Path

import pytest

import scripts.desktop_downloads as desktop_downloads
import scripts.docs_index as docs_index

ROOT = Path(__file__).resolve().parents[2]
RELEASE = ROOT / ".github" / "workflows" / "release.yml"
TAURI = ROOT / ".github" / "workflows" / "tauri-release.yml"
BUILD_BINARY = ROOT / "scripts" / "build_binary.sh"
TAURI_CONF = ROOT / "apps" / "studio" / "src-tauri" / "tauri.conf.json"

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


def test_release_matrix_uses_known_runner_labels() -> None:
    """Retired labels queue forever instead of failing, so pin the live set."""
    text = _normalized(RELEASE)
    assert "macos-13" not in text, "macos-13 retired on 2025-12-04; jobs queue forever"
    runners = set(re.findall(r"runner: (\S+)", text))
    assert runners == {
        "ubuntu-latest",
        "ubuntu-24.04-arm",
        "macos-15",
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


def _checksums_job() -> str:
    text = RELEASE.read_text(encoding="utf-8")
    return text.split("\n  checksums:\n", 1)[1].split("\n  upload-installers:\n", 1)[0]


def test_checksums_are_published_even_when_one_build_leg_dies() -> None:
    """A cancelled matrix leg must not cost every platform its checksums.txt.

    `build` is one matrix job, so one dead runner makes its whole result
    `failure`; gating on that alone skipped this job and shipped v0.16.0 with
    no `checksums.txt` although four archives had attached.
    """
    job = _checksums_job()
    gate = job.split("\n    if: >-\n", 1)[1].split("\n    runs-on:\n", 1)[0]
    assert "always()" in gate
    assert "!cancelled()" in gate
    assert "needs.build.result != 'skipped'" in gate


def test_checksums_job_fails_only_when_no_fragment_exists() -> None:
    job = _checksums_job()
    assert "fragments=(fragments/checksums-*.txt)" in job
    assert "shopt -s nullglob" in job
    assert 'cat "${fragments[@]}"' in job
    # A missing artifact makes download-artifact fail; the combine step owns the
    # decision, so the download step must not abort the job first.
    download = job.split("- name: Download checksums fragments\n", 1)[1].split(
        "- name: Combine per-target checksums\n", 1
    )[0]
    assert "continue-on-error: true" in download


def test_checksums_partial_manifest_summary_avoids_run_interpolation() -> None:
    """Partial manifests must summarize covered archives without `${{ }}` inside `run:`."""
    job = _checksums_job()
    summary = job.split("- name: Summarize partial checksum manifest\n", 1)[1].split(
        "\n      - name: ", 1
    )[0]
    assert "if: success() && needs.build.result != 'success'" in summary
    assert "BUILD_RESULT: ${{ needs.build.result }}" in summary
    run_block = summary.split("run: |\n", 1)[1]
    assert "${{" not in run_block


def test_checksums_job_signs_manifest_and_uploads_minisig() -> None:
    """The CLI release must sign checksums.txt and attach checksums.txt.minisig."""
    job = _checksums_job()
    assert f"ref: {RESOLVED_TAG}" in job
    assert "persist-credentials: false" in job
    assert "cache-dependency-path: apps/studio/package-lock.json" in job

    sign_step = job.split("- name: Sign checksums.txt with the updater key\n", 1)[1].split(
        "\n      - name: ", 1
    )[0]
    assert "TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}" in sign_step
    assert (
        "TAURI_SIGNING_PRIVATE_KEY_PASSWORD: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD }}"
        in sign_step
    )
    run_block = sign_step.split("run: |\n", 1)[1]
    assert "${{" not in run_block
    assert "npx tauri signer sign" in run_block
    assert "--private-key-path" in run_block
    assert "checksums.txt.minisig" in run_block
    assert 'grep -q "untrusted comment"' in run_block

    upload_step = job.split("- name: Upload checksums.txt and signature\n", 1)[1]
    assert "softprops/action-gh-release" in upload_step
    assert "checksums.txt" in upload_step
    assert "checksums.txt.minisig" in upload_step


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


RESOLVE_STEP = "Resolve the open release PR"
AUTO_MERGE_STEP = "Arm auto-merge on the release PR"


def test_the_release_pr_regenerates_the_generated_docs() -> None:
    """A release PR must repair its own stale README block, even on reruns.

    Bumping ``.release-please-manifest.json`` restyles the README's
    cli-downloads badges, so the ``docs`` job and the docs-index tests fail on
    every release PR until the generator runs there. Reruns after transient
    failures can return ``prs_created=false``, so checkout, regeneration, and
    auto-merge must gate on the resolved open PR rather than ``prs_created``.
    """
    text = _normalized(RELEASE_PLEASE)
    assert "scripts/docs_index.py --write" in text, "must run the generator"
    assert "scripts/desktop_downloads.py --prepare" in text, (
        "must prepare the desktop downloads snapshot for the bumped version"
    )
    assert "steps.resolve-pr.outputs.branch != ''" in text, (
        "must gate checkout/regeneration on the resolved open release PR branch"
    )
    assert "steps.resolve-pr.outputs.number != ''" in text, (
        "must gate auto-merge on the resolved open release PR number"
    )
    assert "ref: ${{ steps.resolve-pr.outputs.branch }}" in text, (
        "must check out the resolved release PR branch"
    )
    assert "steps.release.outputs.prs_created == 'true'" not in text, (
        "must not skip reruns when release-please reports prs_created=false"
    )
    assert "steps.app-token.outputs.token" in text, "must push with the token that re-triggers CI"
    assert "git push" in text, "the regenerated block has to reach the PR"


def _fake_gh(tmp_path: Path, response: str = "") -> tuple[Path, Path]:
    """Install a fake `gh` binary that logs calls and prints `response` for `pr list`."""
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    log_path = tmp_path / "gh_calls.log"
    response_path = tmp_path / "gh_response.txt"
    response_path.write_text(response, encoding="utf-8")
    gh_path = bin_dir / "gh"
    gh_path.write_text(
        textwrap.dedent(
            f"""\
            #!/usr/bin/env bash
            set -euo pipefail
            printf '%s\\n' "$*" >> {str(log_path)!r}
            if [ "${{1:-}}" = "pr" ] && [ "${{2:-}}" = "list" ]; then
              cat {str(response_path)!r}
            elif [ "${{1:-}}" = "pr" ] && [ "${{2:-}}" = "view" ]; then
              printf 'OPEN\\n'
            fi
            """
        ),
        encoding="utf-8",
    )
    gh_path.chmod(0o755)
    return bin_dir, log_path


def _run_resolve_pr(
    tmp_path: Path,
    *,
    release_pr: str = "",
    release_prs: str = "",
    gh_response: str = "",
) -> tuple[dict[str, str], str]:
    bin_dir, log_path = _fake_gh(tmp_path, response=gh_response)
    output_file = tmp_path / "github_output.txt"
    output_file.write_text("", encoding="utf-8")
    env = dict(
        os.environ,
        PATH=f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
        GITHUB_OUTPUT=str(output_file),
        GITHUB_REPOSITORY="alehar9320/agentic-odi",
        RELEASE_PR=release_pr,
        RELEASE_PRS=release_prs,
    )
    subprocess.run(
        ["bash", "-c", _step_script(RESOLVE_STEP)],
        cwd=tmp_path,
        check=True,
        capture_output=True,
        env=env,
    )
    outputs = dict(
        line.split("=", 1)
        for line in output_file.read_text(encoding="utf-8").splitlines()
        if "=" in line
    )
    calls = log_path.read_text(encoding="utf-8") if log_path.exists() else ""
    return outputs, calls


def test_resolve_pr_uses_release_please_output_without_querying_github(tmp_path: Path) -> None:
    outputs, calls = _run_resolve_pr(
        tmp_path,
        release_pr='{"number": 1622, "headBranchName": "release-please--branches--main"}',
    )
    assert outputs == {"number": "1622", "branch": "release-please--branches--main"}
    assert calls == ""

    outputs_prs, calls_prs = _run_resolve_pr(
        tmp_path,
        release_pr="",
        release_prs='[{"number": 1622, "headBranchName": "release-please--branches--main"}]',
    )
    assert outputs_prs == {"number": "1622", "branch": "release-please--branches--main"}
    assert calls_prs == ""


def test_resolve_pr_falls_back_to_open_pr_query_when_prs_created_is_false(tmp_path: Path) -> None:
    outputs, calls = _run_resolve_pr(
        tmp_path,
        release_pr="",
        release_prs="[]",
        gh_response='{"number":1622,"headRefName":"release-please--branches--main"}\n',
    )
    assert outputs == {"number": "1622", "branch": "release-please--branches--main"}
    assert "pr list" in calls
    assert "--state open" in calls
    assert "--head release-please--branches--main" in calls


def test_resolve_pr_outputs_empty_when_no_open_release_pr_exists(tmp_path: Path) -> None:
    outputs, calls = _run_resolve_pr(tmp_path, release_pr="", release_prs="", gh_response="")
    assert outputs == {"number": "", "branch": ""}
    assert "pr list" in calls


def test_auto_merge_step_arms_resolved_pr_on_rerun_without_prs_output(tmp_path: Path) -> None:
    for prs_value in ("", "[]"):
        bin_dir, log_path = _fake_gh(tmp_path)
        log_path.unlink(missing_ok=True)
        env = dict(
            os.environ,
            PATH=f"{bin_dir}{os.pathsep}{os.environ['PATH']}",
            GITHUB_REPOSITORY="alehar9320/agentic-odi",
            PRS=prs_value,
            PR_NUMBER="1622",
        )
        subprocess.run(
            ["bash", "-c", _step_script(AUTO_MERGE_STEP)],
            cwd=tmp_path,
            check=True,
            capture_output=True,
            env=env,
        )
        calls = log_path.read_text(encoding="utf-8")
        assert "pr view 1622 --repo alehar9320/agentic-odi --json state --jq .state" in calls
        assert "pr merge --auto --squash 1622 --repo alehar9320/agentic-odi" in calls


def _release_repo(tmp_path: Path) -> tuple[Path, Path]:
    """A throwaway git repo with a bare origin, already released at 1.0.0."""
    repo = tmp_path / "repo"
    (repo / "scripts").mkdir(parents=True)
    shutil.copy2(ROOT / "scripts" / "docs_index.py", repo / "scripts" / "docs_index.py")
    shutil.copy2(
        ROOT / "scripts" / "desktop_downloads.py", repo / "scripts" / "desktop_downloads.py"
    )
    (repo / "website" / "content").mkdir(parents=True)
    (repo / "website" / "content" / "desktop_downloads.json").write_text(
        json.dumps({"version": "1.0.0", "assets": ["Living.Studio_1.0.0_amd64.deb"]}, indent=2)
        + "\n",
        encoding="utf-8",
    )
    (repo / "README.md").write_text(
        f"{docs_index.BEGIN.format(name='packages')}\n"
        "| Path | Distribution | Description |\n|---|---|---|\n"
        f"{docs_index.END.format(name='packages')}\n"
        f"{desktop_downloads.README_BEGIN}\nplaceholder\n{desktop_downloads.README_END}\n"
        f"{docs_index.BEGIN.format(name='cli-downloads')}\nplaceholder\n"
        f"{docs_index.END.format(name='cli-downloads')}\n",
        encoding="utf-8",
    )
    (repo / ".release-please-manifest.json").write_text('{ ".": "1.0.0" }\n', encoding="utf-8")
    docs_index.write(repo)
    desktop_downloads.write_readme(repo)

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
    assert desktop_downloads.check_snapshot(repo) != [], "desktop snapshot must start stale"
    assert "odi_1.0.0_linux_x86_64" in (repo / "README.md").read_text(encoding="utf-8")

    _run_regenerating_step(repo)

    assert docs_index.check(repo) == []
    assert desktop_downloads.check_snapshot(repo) == []
    assert desktop_downloads.check_readme(repo) == []
    readme = (repo / "README.md").read_text(encoding="utf-8")
    assert "odi_1.1.0_linux_x86_64.tar.gz" in readme
    assert "odi_1.0.0_" not in readme
    assert "No desktop builds are published for v1.1.0 yet." in readme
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


def test_tauri_build_legs_do_not_upload_partial_updater_json() -> None:
    """Only the final manifest job may publish latest.json (never per-leg tauri-action)."""
    text = TAURI.read_text(encoding="utf-8")
    build_job = text.split("\n  build:\n", 1)[1].split("\n  manifest:\n", 1)[0]
    assert "uploadUpdaterJson: false" in build_job


def test_tauri_macos_keychain_is_imported_before_sidecar_signing_and_cleaned_up() -> None:
    """Setting APPLE_SIGNING_IDENTITY requires APPLE_CERTIFICATE in a keychain before build_sidecars.sh."""
    text = TAURI.read_text(encoding="utf-8")
    sidecar_proof = text.split("\n  sidecar-proof:\n", 1)[1].split("\n  build:\n", 1)[0]
    build_job = text.split("\n  build:\n", 1)[1].split("\n  manifest:\n", 1)[0]

    for job_name, job_body in (("sidecar-proof", sidecar_proof), ("build", build_job)):
        before_sidecars, after_sidecars = job_body.split("bash scripts/build_sidecars.sh", 1)
        assert "security create-keychain" in before_sidecars, (
            f"{job_name} must import APPLE_CERTIFICATE into a temporary keychain before build_sidecars.sh"
        )
        assert "security import" in before_sidecars
        assert "security set-key-partition-list" in before_sidecars
        assert "security list-keychains" in before_sidecars
        assert "security delete-keychain" in after_sidecars, (
            f"{job_name} must clean up the temporary keychain"
        )
        assert "if: always()" in after_sidecars

    # Build must clean up our sidecar keychain before tauri-action imports its own copy.
    between_sidecars_and_tauri = build_job.split("bash scripts/build_sidecars.sh", 1)[1].split(
        "uses: tauri-apps/tauri-action@v1", 1
    )[0]
    assert "security delete-keychain" in between_sidecars_and_tauri
