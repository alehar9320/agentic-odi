# Round 77 (velocity future window) Implementation Plan

**Goal:** `compute_velocity` windows are `[now-days, now]`; future-dated merges excluded.

**Spec:** `docs/superpowers/specs/2026-12-11-round-077-velocity-future-window-design.md`

## Global Constraints
- Screened rounds 1–76 (round 72 author-type passthrough is a distinct site in the same function).
- TDD: RED pins first (future merged_at counted in 7d/30d today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `tests/scripts/test_factory_queue.py`: future-dated merge excluded from counts/median/vendor; merged exactly at `now` included; all-future → empty windows.
- [ ] Run RED: `uv run pytest tests/scripts/test_factory_queue.py -q`.
- [ ] GREEN in `scripts/factory_queue.py`: `if cutoff <= merged_at <= now:`.
- [ ] Run GREEN (factory suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
