# Round 83 (schedule past timestamp) Implementation Plan

**Goal:** Past/invalid ISO schedule timestamps fail with accurate errors, not cron fallthrough.

**Spec:** `docs/superpowers/specs/2026-12-11-round-083-schedule-past-timestamp-design.md`

## Global Constraints
- Screened rounds 1–82 by diff (Round 28 leaves ISO try/except untouched — verified in its diff).
- TDD: RED pins first (past ISO → "must have 5 fields" today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_schedule.py`: past ISO → ValueError match "in the past"; invalid ISO with T → ValueError match "ISO-8601"; invalid date-only → ValueError match "ISO-8601"; future ISO + date-only still return the instant (guards); cron still works.
- [ ] Run RED: `uv run pytest packages/core/tests/test_schedule.py -q`.
- [ ] GREEN in `schedule.py`: probe/verdict split in ISO branch; ISO-shaped parse failures raise named error.
- [ ] Run GREEN (schedule suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
