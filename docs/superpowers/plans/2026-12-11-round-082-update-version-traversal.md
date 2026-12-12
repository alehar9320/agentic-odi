# Round 82 (update version traversal) Implementation Plan

**Goal:** `perform_update` rejects traversal/absolute version strings before any deletion.

**Spec:** `docs/superpowers/specs/2026-12-11-round-082-update-version-traversal-design.md`

## Global Constraints
- Screened rounds 1–81 (r7 signature, r16 download bounds distinct sites in same module).
- TDD: RED pins first (../victim rmtree today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/cli/tests/test_update_edges.py`: `../victim`, `a/b`, `..\\victim`, absolute path, `..` → UpdateError and target untouched; normal `0.2.0` still installs (existing pins).
- [ ] Run RED: `uv run pytest apps/cli/tests/test_update_edges.py -q`.
- [ ] GREEN in `update.py`: single-segment validation at `perform_update` entry + resolved-parent containment assert; raise `UpdateError`.
- [ ] Run GREEN (update suites); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
