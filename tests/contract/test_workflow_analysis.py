"""Workflow analysis job must exist and be required by ci-green.

This test ensures the ``workflow-analysis`` job is present in ``.github/workflows/ci.yml``
and is a required dependency of the ``ci-green`` aggregate job.
"""

from __future__ import annotations

from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
CI_YML = ROOT / ".github" / "workflows" / "ci.yml"


def _load_ci() -> dict:
    return yaml.safe_load(CI_YML.read_text(encoding="utf-8"))


def test_workflow_analysis_job_exists() -> None:
    """The workflow-analysis job must be defined in ci.yml."""
    ci = _load_ci()
    jobs = ci.get("jobs", {})
    assert "workflow-analysis" in jobs, "workflow-analysis job is missing from ci.yml"

    job = jobs["workflow-analysis"]
    assert job.get("runs-on") == "ubuntu-24.04", "workflow-analysis must run on ubuntu-24.04"
    assert "timeout-minutes" in job, "workflow-analysis must have a timeout"
    assert job.get("permissions", {}).get("contents") == "read", (
        "workflow-analysis must have read-only permissions"
    )

    steps = job.get("steps", [])
    step_names = [step.get("name", "") for step in steps if step.get("name")]
    assert any("actionlint" in name.lower() for name in step_names), (
        "workflow-analysis must run actionlint"
    )
    assert any("zizmor" in name.lower() for name in step_names), "workflow-analysis must run zizmor"


def test_ci_green_requires_workflow_analysis() -> None:
    """The ci-green job must depend on workflow-analysis."""
    ci = _load_ci()
    jobs = ci.get("jobs", {})
    ci_green = jobs.get("ci-green", {})
    needs = ci_green.get("needs", [])
    assert "workflow-analysis" in needs, "ci-green must require workflow-analysis"


def test_workflow_analysis_reports_in_summary() -> None:
    """The ci-green job must report workflow-analysis in its summary."""
    ci = _load_ci()
    jobs = ci.get("jobs", {})
    ci_green = jobs.get("ci-green", {})
    steps = ci_green.get("steps", [])

    verify_step = None
    for step in steps:
        if step.get("name") == "Verify the required jobs and report what was verified":
            verify_step = step
            break

    assert verify_step is not None, "ci-green must have verification step"

    run_script = verify_step.get("run", "")
    assert "WORKFLOW_ANALYSIS" in run_script, "ci-green verification must check WORKFLOW_ANALYSIS"
    assert "workflow analysis" in run_script.lower(), (
        "ci-green summary must include workflow analysis"
    )
