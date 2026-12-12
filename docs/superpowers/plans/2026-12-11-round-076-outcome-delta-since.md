# Round 76 (outcome_delta since) Implementation Plan

**Goal:** `outcome_delta` baseline selection compares instants, not strings; invalid `since` fails loud.

**Spec:** `docs/superpowers/specs/2026-12-11-round-076-outcome-delta-since-design.md`

## Global Constraints
- Screened rounds 1–75 (round 71 persisted_interval is a distinct trust.py site).
- TDD: RED pins first (offset-since silently baselines 00:30Z snapshot today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_trust_seams.py`: offset since before first snapshot → ValidationError; garbage since → ValidationError matching "since"; date-only since selects that midnight; Z-suffix since selects equal instant.
- [ ] Run RED: `uv run pytest packages/core/tests/test_trust_seams.py -q`.
- [ ] GREEN in `trust.py`: `_parse_instant` helper (Z-normalize, naive→UTC); sort/select by instant; invalid since/snapshot-at → ValidationError.
- [ ] Run GREEN (trust seams + trust service suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
