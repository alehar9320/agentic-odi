"""The no-sidecar browser suite must be a required check, not an advisory one.

``#514`` asked for the no-sidecar suite to fail a merge. The job landed in
``.github/workflows/ci.yml``; nothing pinned it, so one edit could put the suite
back behind ``continue-on-error`` and the proof would go quiet again — the
mistake the issue names. These tests hold the four facts that make the lane
required:

* the job runs the suite and carries no job-level ``continue-on-error``;
* a failure leaves a Playwright report to open;
* ``ci-green`` needs it, reads its result, and reports it;
* a red run names the job, so the merge check alone says what to open.
"""

from __future__ import annotations

import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
CI_YML = ROOT / ".github" / "workflows" / "ci.yml"
STUDIO_PACKAGE = ROOT / "apps" / "studio" / "package.json"
JOB_ID = "e2e-no-sidecar"
SUITE_SCRIPT = "test:e2e:no-sidecar"
VERIFY_STEP = "Verify the required jobs and report what was verified"


def _load_ci() -> dict:
    return yaml.safe_load(CI_YML.read_text(encoding="utf-8"))


def _job(job_id: str) -> dict:
    jobs = _load_ci().get("jobs", {})
    assert job_id in jobs, f"{job_id} job is missing from ci.yml"
    return jobs[job_id]


def _steps(job: dict) -> list[dict]:
    return job.get("steps", [])


def _suite_step() -> dict:
    for step in _steps(_job(JOB_ID)):
        if SUITE_SCRIPT in step.get("run", ""):
            return step
    raise AssertionError(f"the {JOB_ID} job must run `npm run {SUITE_SCRIPT}`")


def _verify_step() -> dict:
    for step in _steps(_job("ci-green")):
        if step.get("name") == VERIFY_STEP:
            return step
    raise AssertionError(f"ci-green must have a step named {VERIFY_STEP!r}")


def _verify_script() -> str:
    return _verify_step().get("run", "")


def test_the_suite_script_exists() -> None:
    scripts = json.loads(STUDIO_PACKAGE.read_text(encoding="utf-8")).get("scripts", {})
    assert SUITE_SCRIPT in scripts, f"apps/studio must define the {SUITE_SCRIPT} script"


def test_the_job_runs_the_suite_without_excusing_a_failure() -> None:
    job = _job(JOB_ID)
    # A job-level `continue-on-error` is how the older e2e lane became advisory.
    assert "continue-on-error" not in job, f"{JOB_ID} must not set continue-on-error"

    step = _suite_step()
    assert step.get("continue-on-error") in (None, False), (
        f"the {SUITE_SCRIPT} step must not be allowed to fail quietly"
    )
    assert "if" not in step, (
        f"the {SUITE_SCRIPT} step must run on every attempt, not behind a condition"
    )


def test_a_failure_leaves_a_report_to_open() -> None:
    uploads = [step for step in _steps(_job(JOB_ID)) if "upload-artifact" in step.get("uses", "")]
    assert uploads, f"{JOB_ID} must upload its Playwright report"

    on_failure = [
        step
        for step in uploads
        if "playwright" in step.get("with", {}).get("path", "").lower()
        and step.get("if") == "always()"
    ]
    assert on_failure, (
        f"{JOB_ID} must upload the Playwright report with `if: always()` so a "
        "failed run still leaves something to read"
    )


def test_ci_green_requires_the_no_sidecar_job() -> None:
    needs = _job("ci-green").get("needs", [])
    assert JOB_ID in needs, f"ci-green must require {JOB_ID}"


def test_ci_green_reads_and_reports_the_no_sidecar_result() -> None:
    step = _verify_step()
    assert step.get("env", {}).get("E2E_NO_SIDECAR") == f"${{{{ needs.{JOB_ID}.result }}}}", (
        f"ci-green must read needs.{JOB_ID}.result directly into E2E_NO_SIDECAR"
    )
    script = step.get("run", "")
    assert "E2E_NO_SIDECAR;" in script, (
        "the ci-green result loop must iterate E2E_NO_SIDECAR, so a red lane fails the aggregate"
    )
    assert '"e2e no sidecar (browser)" "$E2E_NO_SIDECAR" required' in script, (
        "the ci-green summary must report the no-sidecar lane as required"
    )


def test_the_error_names_the_job_not_the_shell_variable() -> None:
    script = _verify_script()
    assert 'E2E_NO_SIDECAR) echo "e2e-no-sidecar"' in script, (
        "ci-green must map E2E_NO_SIDECAR back to its job id"
    )
    assert '$(job_name "$job") did not succeed' in script, (
        "a red merge check must name the job to open, not the variable that held its result"
    )
