# Round 96 (percentile fraction validation) Implementation Plan

**Goal:** `percentile` rejects fractions outside [0, 1] (incl. NaN/Inf) with `ValidationError`.

**Spec:** `docs/superpowers/specs/2026-12-11-round-096-percentile-fraction-validation-design.md`

## Global Constraints
- Screened rounds 1–95 by diff (R40 sampler distinct site).
- TDD: RED pins first (-0.5 → 3.0 today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to stats tests: negative/>1/NaN/Inf fractions → ValidationError; boundary 0.0/1.0 + interpolation unchanged.
- [ ] Run RED: `uv run pytest <stats suites> -q`.
- [ ] GREEN in `stats.py`: fraction domain guard at `percentile` entry.
- [ ] Run GREEN (stats + trust/survey suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
