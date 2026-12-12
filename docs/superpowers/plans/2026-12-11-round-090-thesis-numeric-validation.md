# Round 90 (thesis numeric validation) Implementation Plan

**Goal:** `add_thesis` rejects non-finite scores with `MemoryError` instead of fabricating/crashing.

**Spec:** `docs/superpowers/specs/2026-12-11-round-090-thesis-numeric-validation-design.md`

## Global Constraints
- Screened rounds 1–89 by diff (R80/R84/R89 same file, distinct functions).
- TDD: RED pins first (NaN imp → 10.0, NaN opp → IntegrityError today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/studio-api/tests/test_studio_memory.py`: NaN importance → MemoryError; Inf satisfaction → MemoryError; NaN opportunity_score → MemoryError (not IntegrityError); finite out-of-range still clamps; normal thesis still stored.
- [ ] Run RED: `uv run pytest apps/studio-api/tests/test_studio_memory.py -q -k thesis`.
- [ ] GREEN in `memory.py`: `import math`; finite-validate imp/sat/opp at `add_thesis` entry raising `MemoryError`; keep finite clamps.
- [ ] Run GREEN (memory suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
