# Round 107 (funnel stats chronology) Implementation Plan

**Goal:** Funnel `first_seen`/`last_seen` are chronological min/max instants, not append order.

**Spec:** `docs/superpowers/specs/2026-12-11-round-107-funnel-stats-chronology-design.md`

## Global Constraints
- Screened rounds 1–106 by diff (R103 malformed-bound filtering distinct lines in same function).
- TDD: RED pins first (inverted bounds today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_funnel.py`: out-of-order backfilled launches → first=min/last=max instant; mixed-offset strings compare by instant; unparseable string at counts but contributes no bound.
- [ ] Run RED: `uv run pytest packages/core/tests/test_funnel.py -q -k stats`.
- [ ] GREEN in `funnel.py`: parse instants (Z-normalize, naive→UTC), min/max by instant over original strings, unparseable excluded from bounds.
- [ ] Run GREEN (funnel suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
