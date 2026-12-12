# Round 109 (InMemory clear completeness) Implementation Plan

**Goal:** `InMemoryRepository.clear()` empties every state dict declared in `__init__`, matching SQLite.

**Spec:** `docs/superpowers/specs/2026-12-11-round-109-inmemory-clear-completeness-design.md`

## Global Constraints
- Screened rounds 1–108 by diff (R108 delete cascades distinct methods same file).
- TDD: RED pins first (six groups survive clear() today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add parity pin to `packages/core/tests/test_persistence_parity.py`: seed proposals/studies/conversations/messages/observations/brief on both backends, `clear()`, assert all empty.
- [ ] Run RED: `uv run pytest packages/core/tests/test_persistence_parity.py -q -k clear`.
- [ ] GREEN in `repository.py`: rewrite `clear()` body to enumerate `__init__` fields once each (add six missing, drop duplicate clears).
- [ ] Run GREEN (parity + repository suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
