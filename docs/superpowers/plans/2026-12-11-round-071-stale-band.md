# Round 71 (stale confidence band) Implementation Plan

**Goal:** A band that no longer describes the score is cleared on write and flagged stale on read.

**Spec:** `docs/superpowers/specs/2026-12-11-round-071-stale-confidence-band-design.md`

## Global Constraints
- Screened rounds 1–70 (round 40 sampler `sample_size` is a distinct trust.py site).
- TDD: RED pins first (score 18.0 in stale [8.5,10.5] band reads stale=False today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins: `test_trust_service.py` — stale-band echo cleared; one-sided endpoint cleared; sample-count-only change clears; fresh both-endpoint band containing new score kept. `test_trust_seams.py` — persisted_interval score-outside-band → stale True even when latest snapshot equals score.
- [ ] Run RED: `uv run pytest packages/core/tests/test_trust_service.py packages/core/tests/test_trust_seams.py -q`.
- [ ] GREEN: `services.py` band-clearing condition (score/method/sample changed AND NOT fresh both-endpoint band containing new score); `trust.py` containment staleness.
- [ ] Run GREEN (trust suites + test_service.py); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
