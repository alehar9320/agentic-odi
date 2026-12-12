# Round 103 (funnel stats timestamps) Implementation Plan

**Goal:** Funnel `stats()` never publishes fabricated `"None"`/stringified timestamps.

**Spec:** `docs/superpowers/specs/2026-12-11-round-103-funnel-stats-timestamps-design.md`

## Global Constraints
- Screened rounds 1–102 by diff (R93 funnel-event replay branch distinct site).
- TDD: RED pins first (first_seen='None' today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_funnel.py`: missing-at launch followed by valid launch → counts=2, first/last = valid at; all-malformed launches → counts>=1, first/last None; int at contributes no bound.
- [ ] Run RED: `uv run pytest packages/core/tests/test_funnel.py -q -k stats`.
- [ ] GREEN in `funnel.py`: counts from name matches; bounds only from string `at` values.
- [ ] Run GREEN (funnel suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
