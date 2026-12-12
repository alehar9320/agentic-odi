# Round 104 (sync ack integrity) Implementation Plan

**Goal:** `mark_synced` refuses duplicate/invalid seqs atomically; `set_cursor` refuses invalid seqs and same-remote regressions.

**Spec:** `docs/superpowers/specs/2026-12-11-round-104-sync-ack-integrity-design.md`

## Global Constraints
- Screened rounds 1–103 by diff (R22 insert_remote inbound checks distinct site).
- TDD: RED pins first (dup seq accepted, cursor 10→3→-5 today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_intent_store.py`: mark_synced duplicate-in-dict raises + no rows updated; seq held by another event raises; zero/negative/bool/float seq raises ValueError; set_cursor same-url regression raises + cursor unchanged; negative seq raises; URL switch lower seq allowed.
- [ ] Run RED: `uv run pytest packages/core/tests/test_intent_store.py -q -k "mark_synced or cursor"`.
- [ ] GREEN in `intent_store.py`: seq validation + duplicate checks in `mark_synced` (pre-validate, then update in transaction); monotonic/valid checks in `set_cursor`.
- [ ] Run GREEN (intent store suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
