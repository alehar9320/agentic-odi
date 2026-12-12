# Round 67 (cross-job outcome step) Implementation Plan

**Goal:** `add_outcome`/`add_customer_outcome` reject a step_id belonging to another job.

**Spec:** `docs/superpowers/specs/2026-12-11-round-067-cross-job-outcome-step-design.md`

## Global Constraints
- Screened rounds 1–66 (update-path validation rounds 21/24 are distinct sites).
- TDD: RED pins first (cross-job add_outcome succeeds today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to core service tests (locate add_outcome suite): cross-job step → ValidationError("step_id does not belong to job_id") for both add_outcome and add_customer_outcome; own-job step still accepted; missing step still StepNotFoundError.
- [ ] Run RED: `uv run pytest <core suite> -q`.
- [ ] GREEN in `services.py`: `_require_step_of_job` helper (mirrors add_evidence); use in both methods.
- [ ] Run GREEN core suites; ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
