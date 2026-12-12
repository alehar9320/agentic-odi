# Round 106 (add_citations turn validation) Implementation Plan

**Goal:** `add_citations` rejects bool/non-int turns and nonexistent turn ids with `MemoryError`.

**Spec:** `docs/superpowers/specs/2026-12-11-round-106-add-citations-turn-validation-design.md`

## Global Constraints
- Screened rounds 1–105 by diff (R89 append_turn distinct method same file).
- TDD: RED pins first (bool rewrites turn 1; 9999 crashes IntegrityError today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/studio-api/tests/test_studio_conversations.py`: bool turn rejected + turn1 citations unchanged; nonexistent turn → MemoryError; string turn → MemoryError; valid int/Turn still store.
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_conversations.py -q -k citation`.
- [ ] GREEN in `memory.py`: validate turn shape (bool/int/Turn.id int) + existence SELECT before DELETE, raising `MemoryError`.
- [ ] Run GREEN (conversations + memory suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
