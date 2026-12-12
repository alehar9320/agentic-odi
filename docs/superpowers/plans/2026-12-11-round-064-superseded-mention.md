# Round 64 (superseded mention) Implementation Plan

**Goal:** `green-superseded` requires an explicit supersession declaration naming a merged PR.

**Spec:** `docs/superpowers/specs/2026-12-11-round-064-superseded-mention-design.md`

## Global Constraints
- Screened rounds 1–63 (distinct site in pr_sweep; factory_queue rounds 62/63 were pickers/stale-claim).
- TDD: RED pins first (mention-only bodies bucket green-superseded today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `tests/scripts/test_pr_sweep.py`: mention-only bodies (follow-up/reverts/depends/changelog) → not superseded; explicit forms (superseded by / supersedes / replaced by / /pull/ URL, negated-guard) → superseded only when merged.
- [ ] Run RED: `uv run pytest tests/scripts/test_pr_sweep.py -q`.
- [ ] GREEN in `scripts/pr_sweep.py`: `SUPERSEDED_REFERENCE` regex (verb + `#N` or `/pull/N` URL, `(?!\w)` boundary); `_superseded_numbers()` skips negated matches; `_is_superseded` uses it; remove `PR_REFERENCE`.
- [ ] Run GREEN (sweep + factory_queue suites — factory consumes sweep buckets); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; studio typecheck sandbox caveat if it alone fails).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
