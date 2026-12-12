# Round 88 (assert asked blank answers) Implementation Plan

**Goal:** Blank and substring-only answers no longer count as heard in `assert_asked_before_scoring`.

**Spec:** `docs/superpowers/specs/2026-12-11-round-088-assert-asked-blank-answers-design.md`

## Global Constraints
- Screened rounds 1–87 by diff (R57 claim-check verification distinct; R85/R87 other evaluation rules distinct lines).
- TDD: RED pins first (''/' '/'yes'-in-Yesterday pass today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to evaluation tests: blank/whitespace answer → ScoreBeforeQuestionsError; answer "yes" with only "Yesterday…" customer turn → raises; verbatim phrase still heard; multi-word answer crossing punctuation still heard.
- [ ] Run RED: `uv run pytest <evaluation suites> -q`.
- [ ] GREEN in `evaluation.py`: token-sequence containment for the hearing check (blank token list never heard).
- [ ] Run GREEN (evaluation + service suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
