# Round 93 (unknown event replay logging) Implementation Plan

**Goal:** Unknown event types are skipped (pinned semantics) but logged once per type.

**Spec:** `docs/superpowers/specs/2026-12-11-round-093-unknown-event-replay-logging-design.md`

## Global Constraints
- Screened rounds 1–92 by diff (R16 merge-drop logging is a distinct layer/site).
- TDD: RED pins first (zero warnings on reload today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pin to `packages/core/tests/test_sqlite_repository.py`: two unknown events of one type + one of another → exactly 2 WARNING records (one per type) on reload, reads still ignore them.
- [ ] Run RED: `uv run pytest packages/core/tests/test_sqlite_repository.py -q -k unknown`.
- [ ] GREEN in `sqlite_repository.py`: module logger; `_warned_unknown_event_types` set reset in `_load_snapshot`; `else` branch logs once per type.
- [ ] Run GREEN (sqlite repository suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
