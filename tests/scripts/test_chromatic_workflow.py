"""Chromatic cost guards: TurboSnap, non-Studio skip, and quota fallback.

The free plan pauses builds at 5,000 billed snapshots per month (CLI exit 11).
These checks pin the settings that keep CI inside that allowance and keep a
paused quota from showing as a failing pull-request check.
"""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW_PATH = ROOT / ".github" / "workflows" / "chromatic.yml"
WORKFLOW = WORKFLOW_PATH.read_text(encoding="utf-8")
WORKFLOW_DATA = yaml.safe_load(WORKFLOW)
CONFIG = json.loads(
    (ROOT / "apps" / "studio" / "chromatic.config.json").read_text(encoding="utf-8")
)
VITEST_CONFIG = (ROOT / "apps" / "studio" / "vitest.visual.config.ts").read_text(encoding="utf-8")


def _gate_script() -> str:
    steps = WORKFLOW_DATA["jobs"]["chromatic"]["steps"]
    for step in steps:
        if step.get("id") == "visual":
            return str(step["run"])
    raise AssertionError("visual gate step not found in chromatic.yml")


def _git(repo: Path, *args: str) -> str:
    result = subprocess.run(
        ["git", *args],
        cwd=repo,
        check=True,
        capture_output=True,
        text=True,
    )
    return result.stdout.strip()


def _init_repo(tmp_path: Path) -> tuple[Path, str]:
    repo = tmp_path / "repo"
    repo.mkdir()
    _git(repo, "init", "-b", "main")
    _git(repo, "config", "user.email", "test@example.com")
    _git(repo, "config", "user.name", "Test")
    (repo / "apps" / "studio" / "public").mkdir(parents=True)
    (repo / "apps" / "studio" / "public" / "logo.svg").write_text("<svg/>", encoding="utf-8")
    (repo / "docs").mkdir()
    (repo / "docs" / "readme.md").write_text("base\n", encoding="utf-8")
    _git(repo, "add", ".")
    _git(repo, "commit", "-m", "base")
    base_sha = _git(repo, "rev-parse", "HEAD")
    _git(repo, "update-ref", "refs/remotes/origin/main", base_sha)
    return repo, base_sha


def _run_gate(repo: Path, *, ref: str, head_sha: str, before: str = "") -> str:
    output_file = repo / ".github_output"
    output_file.write_text("", encoding="utf-8")
    env = {
        **os.environ,
        "EVENT_NAME": "push",
        "EVENT_BEFORE": before,
        "REF": ref,
        "HEAD_SHA": head_sha,
        "GITHUB_OUTPUT": str(output_file),
    }
    subprocess.run(
        ["bash", "-c", _gate_script()],
        cwd=repo,
        env=env,
        check=True,
        capture_output=True,
        text=True,
    )
    outputs = dict(
        line.split("=", 1)
        for line in output_file.read_text(encoding="utf-8").splitlines()
        if "=" in line
    )
    return outputs["needed"]


def test_chromatic_config_enables_turbosnap_with_externals() -> None:
    assert CONFIG["onlyChanged"] is True
    assert "apps/studio/public/**" in CONFIG["externals"]
    assert "apps/studio/vitest.visual.config.ts" in CONFIG["externals"]


def test_vitest_plugin_enables_turbosnap() -> None:
    plugin = VITEST_CONFIG.split("chromaticPlugin({", 1)[1].split("}),", 1)[0]
    assert "turboSnap: true" in plugin
    assert "pauseAnimationAtEnd: true" in plugin


def test_workflow_stays_on_push_and_fetches_full_history() -> None:
    # TurboSnap is incompatible with pull_request merge commits and needs history.
    triggers = WORKFLOW.split("\njobs:\n", 1)[0]
    assert "push:" in triggers
    assert "pull_request:" not in triggers
    assert "workflow_dispatch:" in triggers
    assert "fetch-depth: 0" in WORKFLOW


def test_workflow_checks_the_token_before_installing_dependencies() -> None:
    assert WORKFLOW.index("Check the Chromatic project token") < WORKFLOW.index(
        "Install dependencies"
    )
    assert "dependabot[bot]" in WORKFLOW


def test_non_studio_push_is_skipped_and_studio_push_runs(tmp_path: Path) -> None:
    repo, base_sha = _init_repo(tmp_path)

    # Feature branch with docs-only change skips Chromatic.
    _git(repo, "checkout", "-b", "feat/docs-only")
    (repo / "docs" / "readme.md").write_text("docs change\n", encoding="utf-8")
    _git(repo, "add", "docs/readme.md")
    _git(repo, "commit", "-m", "docs only")
    docs_sha = _git(repo, "rev-parse", "HEAD")
    assert _run_gate(repo, ref="refs/heads/feat/docs-only", head_sha=docs_sha) == "false"

    # Push on main with docs-only change also skips via EVENT_BEFORE.
    assert _run_gate(repo, ref="refs/heads/main", head_sha=docs_sha, before=base_sha) == "false"

    # Feature branch changing apps/studio runs Chromatic.
    (repo / "apps" / "studio" / "public" / "logo.svg").write_text("<svg>v2</svg>", encoding="utf-8")
    _git(repo, "add", "apps/studio/public/logo.svg")
    _git(repo, "commit", "-m", "studio change")
    studio_sha = _git(repo, "rev-parse", "HEAD")
    assert _run_gate(repo, ref="refs/heads/feat/docs-only", head_sha=studio_sha) == "true"
    assert _run_gate(repo, ref="refs/heads/main", head_sha=studio_sha, before=docs_sha) == "true"

    publish = WORKFLOW.split("Publish to Chromatic", 1)[1]
    assert 'if [ "$VISUAL_NEEDED" = "false" ]; then' in publish
    assert "npm run chromatic -- --skip" in publish


def test_gate_detects_studio_file_moved_out_and_large_diffs(tmp_path: Path) -> None:
    repo, _ = _init_repo(tmp_path)
    _git(repo, "checkout", "-b", "feat/move-out")

    # Moving a Studio file out to docs/ without content changes must still trigger a build.
    _git(repo, "mv", "apps/studio/public/logo.svg", "docs/logo.svg")
    _git(repo, "commit", "-m", "move studio asset to docs")
    move_sha = _git(repo, "rev-parse", "HEAD")
    assert _run_gate(repo, ref="refs/heads/feat/move-out", head_sha=move_sha) == "true"

    # A Studio path followed by many non-Studio paths must not SIGPIPE under pipefail.
    docs_dir = repo / "docs" / "many"
    docs_dir.mkdir(parents=True)
    for idx in range(1500):
        (docs_dir / f"long-documentation-page-number-{idx:04d}.md").write_text(
            "x", encoding="utf-8"
        )
    _git(repo, "add", "docs/many")
    _git(repo, "commit", "-m", "add many docs")
    large_sha = _git(repo, "rev-parse", "HEAD")
    assert _run_gate(repo, ref="refs/heads/feat/move-out", head_sha=large_sha) == "true"


def test_quota_pause_marks_the_commit_skipped_and_warns() -> None:
    publish = WORKFLOW.split("Publish to Chromatic", 1)[1]
    assert 'if [ "$status" -eq 11 ]; then' in publish
    assert "::warning::" in publish
    assert "GITHUB_STEP_SUMMARY" in publish
    # One --skip for non-Studio pushes, one after exit code 11, and other exits fail.
    assert publish.count("--skip") >= 2
    assert 'exit "$status"' in publish
