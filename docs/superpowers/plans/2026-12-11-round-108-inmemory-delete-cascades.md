# Round 108 (InMemory delete cascades) Implementation Plan

**Goal:** InMemory deletes cascade extracted candidates, decisions, and survey sets exactly like replay.

**Spec:** `docs/superpowers/specs/2026-12-11-round-108-inmemory-delete-cascades-design.md`

## Global Constraints
- Screened rounds 1–107 by diff (R94 replay logging distinct site).
- TDD: RED pins first (all five groups survive delete_job in memory today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add parity pins (both backends): seed job/step/outcome + extracted candidate + decision/bet/measurement + survey set; after delete_job/step/outcome respectively, all groups empty for that subtree.
- [ ] Run RED: `uv run pytest packages/core/tests/test_persistence_parity.py -q -k cascade`.
- [ ] GREEN in `repository.py`: `_cascade_decisions` + `_drop_orphan_survey_input_sets` helpers on InMemoryRepository; extracted-candidate deletion + helper calls in delete_job/delete_step/delete_outcome mirroring replay order.
- [ ] Run GREEN (parity + repository suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
