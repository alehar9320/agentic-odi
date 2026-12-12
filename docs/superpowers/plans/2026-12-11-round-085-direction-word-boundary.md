# Round 85 (direction word boundary) Implementation Plan

**Goal:** Direction detection requires a word boundary after minimize/maximize.

**Spec:** `docs/superpowers/specs/2026-12-11-round-085-direction-word-boundary-design.md`

## Global Constraints
- Screened rounds 1–84 by diff (Round 57 guards solution nouns in same file, never direction line — verified).
- TDD: RED pins first (Maximizefoo valid today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to evaluation tests: `Maximizefoo…`, `Minimizex…`, `Minimizer…` → direction None/invalid; normal Minimize/Maximize statements still valid directions.
- [ ] Run RED: `uv run pytest <evaluation suite> -q`.
- [ ] GREEN in `evaluation.py`: regex `^(minimize|maximize)\b` for Rule 1 detection.
- [ ] Run GREEN (evaluation + service suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
