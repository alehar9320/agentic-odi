# Round 97 (objective link shape) Implementation Plan

**Goal:** Malformed objective-link entries raise `ValidationError`, never raw `KeyError`/`TypeError`.

**Spec:** `docs/superpowers/specs/2026-12-11-round-097-objective-link-shape-design.md`

## Global Constraints
- Screened rounds 1–96 by diff (R21/R24/R57/R71 update_outcome sites distinct from resolver body).
- TDD: RED pins first (KeyError/TypeError today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `packages/core/tests/test_service.py`: parametrize malformed entries (missing text, missing field, string entry, None entry) → ValidationError match "objective link"; valid links still resolve.
- [ ] Run RED: `uv run pytest packages/core/tests/test_service.py -q -k objective`.
- [ ] GREEN in `services.py`: shape guard in `_resolve_objective_links` (Mapping + field/text keys) raising `ValidationError` with entry index.
- [ ] Run GREEN (service suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
