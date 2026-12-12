# Round 87 (classify opportunity non-finite) Implementation Plan

**Goal:** Non-finite scores classify as `unscored`, never a real segment.

**Spec:** `docs/superpowers/specs/2026-12-11-round-087-classify-opportunity-nonfinite-design.md`

## Global Constraints
- Screened rounds 1–86 by diff (Round 85 direction line distinct site in same file).
- TDD: RED pins first (NaN→overserved, inf→underserved today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_opportunity_ranking.py`: NaN/+inf/-inf → "unscored".
- [ ] Run RED: `uv run pytest packages/core/tests/test_opportunity_ranking.py -q`.
- [ ] GREEN in `evaluation.py`: `import math`; `score is None or not math.isfinite(score)` → "unscored".
- [ ] Run GREEN (opportunity ranking + parity + evaluation suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
