# Round 94 (merge updates drop logging) Implementation Plan

**Goal:** Dropped replay updates (missing entity / failed validation) warn once per model+entity+reason.

**Spec:** `docs/superpowers/specs/2026-12-11-round-094-merge-updates-drop-logging-design.md`

## Global Constraints
- Screened rounds 1–93 by diff (R21/R24 write-path validation distinct; R93 unknown-type logging sibling — dedupe logger at merge).
- TDD: RED pins first (0 warnings on reload today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_sqlite_repository.py`: invalid update payload warns once + entity unchanged; repeated invalid updates same entity warn once; missing-entity update warns once; valid replay produces no warnings.
- [ ] Run RED: `uv run pytest packages/core/tests/test_sqlite_repository.py -q -k merge or unknown`.
- [ ] GREEN in `sqlite_repository.py`: `import logging` + module `log`; `_warned_merge_drops` reset in `_load_snapshot`; `_merge_updates` instance method with `_warn_drop` helper.
- [ ] Run GREEN (sqlite suite + tour/docs subset); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
