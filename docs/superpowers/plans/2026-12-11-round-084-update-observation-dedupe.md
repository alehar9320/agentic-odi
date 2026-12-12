# Round 84 (update observation dedupe) Implementation Plan

**Goal:** Text edits cannot create a second live row for an existing claim.

**Spec:** `docs/superpowers/specs/2026-12-11-round-084-update-observation-dedupe-design.md`

## Global Constraints
- Screened rounds 1–83 by diff (Round 80 add-path dedupe distinct site).
- TDD: RED pins first (edited duplicate created today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/studio-api/tests/test_studio_memory.py`: edit B text onto active A (same subject) → MemoryError, B unchanged; edit onto dismissed A's text → allowed; unique-text edit still works; same-text resubmission unaffected.
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_memory.py -q`.
- [ ] GREEN in `memory.py`: in `update_observation`, on text change query other non-dismissed same-subject/same-text row; raise `MemoryError` before applying updates.
- [ ] Run GREEN (memory + conversations suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
