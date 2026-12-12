# Round 110 (probe checked_at wall clock) Implementation Plan

**Goal:** Probe `checked_at` is a real wall-clock instant; TTL still uses the injected monotonic clock.

**Spec:** `docs/superpowers/specs/2026-12-11-round-110-probe-checked-at-wall-clock-design.md`

## Global Constraints
- Screened rounds 1–109 by diff (R81 URL validation, R100 client lifecycle distinct sites in same file).
- TDD: RED pin first (checked_at starts 1970- today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pin to `apps/studio-api/tests/test_studio_probes.py`: probe with injected monotonic now=12345.6 → `checked_at` parses within [before, after] wall window (not 1970).
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_probes.py -q -k checked_at`.
- [ ] GREEN in `probes.py`: stamp `checked_at` from `time.time()`; keep injected `now()` for TTL/eviction only.
- [ ] Run GREEN (probes + models suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
