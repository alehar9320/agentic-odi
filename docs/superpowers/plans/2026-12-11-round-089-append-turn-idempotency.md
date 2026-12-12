# Round 89 (append_turn idempotency) Implementation Plan

**Goal:** Retried `append_turn` with the same `message_id` returns the existing row instead of duplicating.

**Spec:** `docs/superpowers/specs/2026-12-11-round-089-append-turn-idempotency-design.md`

## Global Constraints
- Screened rounds 1–88 by diff (R80/R84 observation dedupe distinct sites in same file).
- TDD: RED pins first (rowids 1,2 for same message_id today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/studio-api/tests/test_studio_memory.py`: same message_id twice → same rowid, one turn; different ids → two turns; None ids → two turns; same id different content → first wins.
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_memory.py -q -k turn`.
- [ ] GREEN in `memory.py`: in `append_turn` under lock, existing `(conversation_id, message_id)` lookup returns existing id before insert.
- [ ] Run GREEN (memory + conversations suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
