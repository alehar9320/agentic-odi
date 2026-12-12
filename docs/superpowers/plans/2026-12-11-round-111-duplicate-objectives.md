# Round 111 (duplicate objectives) Implementation Plan

**Goal:** `objectives_from_v2mom` emits each objective key once; unfunded counts distinct objectives.

**Spec:** `docs/superpowers/specs/2026-12-11-round-111-duplicate-objectives-design.md`

## Global Constraints
- Screened rounds 1–110 by diff (R97 link shape in services distinct site).
- TDD: RED pins first (unfunded=3 for one objective today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_traceability.py`: duplicate/case-variant methods collapse to one objective (first text wins); unfunded counts distinct objectives; distinct objectives untouched.
- [ ] Run RED: `uv run pytest packages/core/tests/test_traceability.py -q`.
- [ ] GREEN in `traceability.py`: seen-key dedupe in `objectives_from_v2mom`.
- [ ] Run GREEN (traceability + service suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
