"""Chromatic cost guards: TurboSnap, non-Studio skip, and quota fallback.

The free plan pauses builds at 5,000 billed snapshots per month (CLI exit 11).
These checks pin the settings that keep CI inside that allowance and keep a
paused quota from showing as a failing pull-request check.
"""

from __future__ import annotations

import json
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = (ROOT / ".github" / "workflows" / "chromatic.yml").read_text(encoding="utf-8")
CONFIG = json.loads(
    (ROOT / "apps" / "studio" / "chromatic.config.json").read_text(encoding="utf-8")
)
VITEST_CONFIG = (ROOT / "apps" / "studio" / "vitest.visual.config.ts").read_text(encoding="utf-8")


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


def test_non_studio_push_is_skipped_with_a_passing_check() -> None:
    gate = WORKFLOW.split("Decide whether visual inputs changed", 1)[1].split(
        "- uses: actions/setup-node", 1
    )[0]
    assert "apps/studio/" in gate
    assert "origin/main" in gate
    assert "EVENT_BEFORE" in gate

    publish = WORKFLOW.split("Publish to Chromatic", 1)[1]
    assert 'if [ "$VISUAL_NEEDED" = "false" ]; then' in publish
    assert "npm run chromatic -- --skip" in publish


def test_quota_pause_marks_the_commit_skipped_and_warns() -> None:
    publish = WORKFLOW.split("Publish to Chromatic", 1)[1]
    assert 'if [ "$status" -eq 11 ]; then' in publish
    assert "::warning::" in publish
    assert "GITHUB_STEP_SUMMARY" in publish
    # One --skip for non-Studio pushes, one after exit code 11, and other exits fail.
    assert publish.count("--skip") >= 2
    assert 'exit "$status"' in publish
