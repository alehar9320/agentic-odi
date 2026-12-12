# Round 66 (claims argument evidence) Implementation Plan

**Goal:** Only tool-result records enter `EvidenceIndex`; fabricated argument ids classify uncited.

**Spec:** `docs/superpowers/specs/2026-12-11-round-066-claims-argument-evidence-design.md`

## Global Constraints
- Screened rounds 1–65 (claims.py ingestion untouched).
- TDD: RED pins first (argument-only id + error result → cited today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/studio-api/tests/test_studio_claims.py`: argument-only fabricated id (resolver=None-result, and no-resolver) → uncited/UNKNOWN_EVIDENCE_ID, no evidence; error-result ingest does not cite; result record for a different id cites only that id.
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_claims.py -q`.
- [ ] GREEN in `claims.py`: remove argument-remembering block in `ingest`; docstring states results-only trust boundary.
- [ ] Run GREEN (claims + conversations suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
