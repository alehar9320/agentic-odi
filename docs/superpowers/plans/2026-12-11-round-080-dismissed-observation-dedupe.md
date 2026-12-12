# Round 80 (dismissed observation dedupe) Implementation Plan

**Goal:** Re-stating a dismissed observation creates a fresh visible row; active dedupe unchanged.

**Spec:** `docs/superpowers/specs/2026-12-11-round-080-dismissed-observation-dedupe-design.md`

## Global Constraints
- Screened rounds 1–79 (round 37 forget-clearing distinct site).
- TDD: RED pins first (dismissed row returned on re-add today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/studio-api/tests/test_studio_memory.py`: re-add after dismiss creates new visible row with new kind/confidence (old dismissed row retained); active duplicate still dedupes to same id; re-add after re-diminssal cycles correctly.
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_memory.py -q`.
- [ ] GREEN in `memory.py`: `_find_observation` filters `status != 'dismissed'` in both query branches.
- [ ] Run GREEN (memory + conversations suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
