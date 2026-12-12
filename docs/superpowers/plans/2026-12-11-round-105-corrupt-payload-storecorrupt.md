# Round 105 (corrupt payload StoreCorrupt) Implementation Plan

**Goal:** Corrupt event payloads raise `StoreCorrupt` naming file + event id from `get_stream`.

**Spec:** `docs/superpowers/specs/2026-12-11-round-105-corrupt-payload-storecorrupt-design.md`

## Global Constraints
- Screened rounds 1–104 by diff (R93 unknown-type logging distinct site; R25 code_for_error consumer).
- TDD: RED pins first (raw JSONDecodeError today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_intent_store.py`: corrupt payload → StoreCorrupt matching event id + path; valid payloads still decode; empty payload still {}.
- [ ] Run RED: `uv run pytest packages/core/tests/test_intent_store.py -q`.
- [ ] GREEN in `intent_store.py`: `_to_event` instance method; wrap `json.loads` raising `StoreCorrupt(self._db_path, [...])`.
- [ ] Run GREEN (intent store + sqlite repository suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
