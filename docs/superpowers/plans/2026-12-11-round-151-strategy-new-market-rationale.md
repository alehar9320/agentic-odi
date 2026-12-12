# Round 151 — strategy NEW_MARKET rationale truthfulness: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-151-strategy-new-market-rationale-design.md`

Reuses: the DIFFERENTIATED branch's existing priority-fallback phrasing in
the same function. No builder/selection-logic change.

## Steps

1. Branch `opencode/2026-12-11-round-151` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pin to `packages/core/tests/test_strategy.py` beside
   `test_a_new_market_rejection_says_why_when_nothing_is_orphaned` —
   orphan-present differentiated win → new_market `why` does not contain
   "already in the store" and names the priority loss ("stronger
   evidence"). Confirm the false sentence first.
3. GREEN in `strategy.py` `_rejected_reason` NEW_MARKET orphans branch:
   return "orphaned outcomes exist, but another path has stronger evidence
   right now". No-orphans branch byte-identical.
4. QA: strategy suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
