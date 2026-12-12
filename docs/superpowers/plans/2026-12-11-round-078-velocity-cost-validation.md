# Round 78 (velocity cost validation) Implementation Plan

**Goal:** Only finite, non-negative, non-boolean `cost_usd` values count as reported cost.

**Spec:** `docs/superpowers/specs/2026-12-11-round-078-velocity-cost-validation-design.md`

## Global Constraints
- Screened rounds 1–77 by diff (r72 author-type r77 window bounds are adjacent distinct lines).
- TDD: RED pins first (true→1.0, -50→-50.0 today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `tests/scripts/test_factory_queue.py`: parametrize invalid cost tokens (`true`, `-50`, `NaN`, `Infinity`) → `reported_cost_usd is None`; valid (`12.5`→12.5, `0`→0.0) reported.
- [ ] Run RED: `uv run pytest tests/scripts/test_factory_queue.py -q`.
- [ ] GREEN in `scripts/factory_queue.py`: `import math`; guard `not bool and isfinite and >= 0` before append.
- [ ] Run GREEN (factory suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
