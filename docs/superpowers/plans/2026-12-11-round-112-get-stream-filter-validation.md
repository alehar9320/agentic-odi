# Round 112 (get_stream filter validation) Implementation Plan

**Goal:** Contradictory/negative `get_stream` cursors raise `ValueError` instead of silently returning empty/all.

**Spec:** `docs/superpowers/specs/2026-12-11-round-112-get-stream-filter-validation-design.md`

## Global Constraints
- Screened rounds 1–111 by diff (R104 ack/cursor writes distinct method).
- TDD: RED pins first (combo → [] today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_intent_store.py`: unsynced+after_server_seq raises ValueError; negative after_server_seq raises; negative after_id raises; unsynced alone and after_server_seq=0+unsynced still work.
- [ ] Run RED: `uv run pytest packages/core/tests/test_intent_store.py -q -k stream`.
- [ ] GREEN in `intent_store.py`: entry validation in `get_stream` (combo + negative cursors).
- [ ] Run GREEN (intent store + sqlite suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
