# Round 63 (stale-claim substring) Implementation Plan

**Goal:** `find_stale_claims` matches whole issue-reference tokens, not substrings.

**Spec:** `docs/superpowers/specs/2026-12-11-round-063-stale-claim-substring-design.md`

## Global Constraints
- Screened: rounds 1–62 (round 62 touched `factory_queue._pick_size` only — different site).
- TDD: RED pins first (issue #12 suppressed by `#123` body).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `tests/scripts/test_factory_queue.py`: longer-number body does not suppress #12; exact `#12` / `(#12)` / `#12.` suppresses; `#123456` colour does not suppress #123.
- [ ] Run RED: `uv run pytest tests/scripts/test_factory_queue.py -q` (boundary pins fail).
- [ ] GREEN: `import re`; `_ISSUE_REF_RE = re.compile(r"(?<![\w#])#(\d+)(?!\w)")` near `STALE_CLAIM_AGE`; build `referenced` int set once; replace substring check.
- [ ] Run GREEN + touched suites; ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (studio typecheck sandbox caveat documented if it fails on missing modules only).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
