"""Workflow YAML is analyzed before it is trusted, and the analysis blocks merges.

`actionlint` reads the syntax, the expressions and each action's declared
inputs; `zizmor` reads the security shape of the same files. Neither existed in
CI, so a typo in `needs:` or an action called with an input it does not declare
reached `main` and only surfaced as a red run. These locks keep the gate honest
in the four ways it can rot: a tool silently dropped, an unpinned or
unverified download, an advisory flag, or a job that no longer gates `CI green`.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
CI = ROOT / ".github" / "workflows" / "ci.yml"
ZIZMOR_CONFIG = ROOT / ".github" / "zizmor.yml"
COMPOSITE_ACTIONS = ROOT / ".github" / "actions"

JOB = "workflow-analysis"


def _workflow() -> dict:
    return yaml.safe_load(CI.read_text(encoding="utf-8"))


def _job() -> dict:
    return _workflow()["jobs"][JOB]


def _run_blocks() -> str:
    return "\n".join(step.get("run", "") for step in _job()["steps"] if isinstance(step, dict))


def test_the_analysis_job_is_required_by_ci_green() -> None:
    required = _workflow()["jobs"]["ci-green"]["needs"]

    assert JOB in required, "a workflow analyzer that does not gate the merge is decoration"


def test_ci_green_counts_the_job_and_reports_it() -> None:
    steps = _workflow()["jobs"]["ci-green"]["steps"]
    script = "\n".join(step.get("run", "") for step in steps)
    env = {key: value for step in steps for key, value in (step.get("env") or {}).items()}

    assert env["WORKFLOW_ANALYSIS"] == "${{ needs.workflow-analysis.result }}"
    # The loop is what actually fails the aggregate; the table is what a human reads.
    loop = re.search(r"for job in ([A-Z0-9_ ]+); do", script)
    assert loop is not None
    assert "WORKFLOW_ANALYSIS" in loop.group(1).split()
    assert "workflow analysis" in script


def test_both_analyzers_run() -> None:
    script = _run_blocks()

    assert re.search(r"^actionlint ", script, re.MULTILINE), "actionlint must run"
    assert re.search(r"^zizmor ", script, re.MULTILINE), "zizmor must run"


def test_neither_analyzer_is_advisory() -> None:
    job = _job()

    assert "continue-on-error" not in str(job), "an advisory analyzer is not a gate"
    assert "|| true" not in _run_blocks()


def test_the_job_is_cheap_and_read_only() -> None:
    job = _job()

    assert job["permissions"] == {"contents": "read"}
    assert int(job["timeout-minutes"]) <= 10


def test_every_download_is_version_pinned_and_digest_checked() -> None:
    install = [
        step
        for step in _job()["steps"]
        if isinstance(step, dict) and "Install" in step.get("name", "")
    ]

    assert len(install) == 2, "one pinned install per analyzer"
    for step in install:
        env = step["env"]
        assert re.fullmatch(r"\d+\.\d+\.\d+", str(env["VERSION"])), "pin an exact version"
        assert re.fullmatch(r"[0-9a-f]{64}", str(env["SHA256"])), "record the tarball digest"
        run = step["run"]
        assert "sha256sum --check" in run, "downloads must be verified before they run"
        assert "releases/latest" not in run, "a latest release is not a pin"


def test_the_security_audit_reads_its_accepted_findings() -> None:
    script = _run_blocks()

    assert "--config .github/zizmor.yml" in script
    # Both thresholds are the contract: a finding below either bar is a hypothesis.
    assert "--min-severity high" in script
    assert "--min-confidence high" in script


def test_accepted_findings_are_scoped_to_files_not_to_the_rule() -> None:
    config = yaml.safe_load(ZIZMOR_CONFIG.read_text(encoding="utf-8"))
    rules = config["rules"]

    assert "unpinned-uses" in rules, "the pinning debt is the audit this change had to accept"
    for rule, settings in rules.items():
        ignored = settings["ignore"]
        assert ignored, f"{rule} accepts findings but names no file"
        for entry in ignored:
            assert re.fullmatch(r"[a-z0-9-]+\.yml(:\d+(:\d+)?)?", entry), (
                f"{rule}: {entry!r} is not a zizmor file-or-location ignore"
            )


def test_every_accepted_rule_is_justified_in_the_config() -> None:
    text = ZIZMOR_CONFIG.read_text(encoding="utf-8")

    assert "#1218" in text, "the pinning debt names the issue that removes it"
    for comment in re.findall(r"^  # (.+)$", text, re.MULTILINE):
        assert len(comment.split()) >= 5, f"a one-word acceptance is not a rationale: {comment!r}"


def test_composite_action_findings_are_suppressed_inline() -> None:
    """zizmor cannot list a composite action in its config, so the acceptance
    must be visible in the file itself rather than silently unenforced."""
    config = yaml.safe_load(ZIZMOR_CONFIG.read_text(encoding="utf-8"))
    accepted_files = {
        entry.split(":")[0] for settings in config["rules"].values() for entry in settings["ignore"]
    }

    for action in COMPOSITE_ACTIONS.rglob("action.yml"):
        text = action.read_text(encoding="utf-8")
        unpinned = [
            line
            for line in text.splitlines()
            if re.search(r"^\s*(?:- )?uses: \S+@", line) and "zizmor: ignore[" not in line
        ]
        assert not unpinned, (
            f"{action.relative_to(ROOT)} has unpinned actions with no inline acceptance: {unpinned}"
        )
    assert accepted_files, "the config must still scope its acceptances"
