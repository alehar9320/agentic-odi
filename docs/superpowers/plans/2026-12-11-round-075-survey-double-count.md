# Round 75 (survey double-count) Implementation Plan

**Goal:** `aggregate_survey` rejects a respondent counted twice for one outcome via different reference forms.

**Spec:** `docs/superpowers/specs/2026-12-11-round-075-survey-double-count-design.md`

## Global Constraints
- Screened rounds 1–74 (round 20 plan-side dedupe distinct; write path here).
- TDD: RED pins first (15 respondents → n=30 measured today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_survey.py`: mixed id+statement rows for same respondent → ValidationError from aggregate_survey; same respondent on different outcomes still aggregates; service-level: import_survey mixed refs raises.
- [ ] Run RED: `uv run pytest packages/core/tests/test_survey.py -q`.
- [ ] GREEN in `survey.py`: post-resolution `(outcome_id, respondent)` seen-set in `aggregate_survey` raising ValidationError on repeat.
- [ ] Run GREEN (survey + trust suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; disk-full caveat documented if Errno 28 recurs).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
