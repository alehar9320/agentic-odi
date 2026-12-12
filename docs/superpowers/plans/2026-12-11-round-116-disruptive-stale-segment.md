# Round 116 — DISRUPTIVE zero-bet fabrication: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-116-disruptive-stale-segment-design.md`

Reuses: Round 1's underserved-path evidence discipline (non-empty ids +
resolved evidence before building). No new file, no new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-116` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_strategy.py` —
   - Overserved segment with `outcome_ids=[]` → `propose_strategy` is `None`.
   - Overserved segment with phantom ids (no matching outcomes) → `None`.
   - Stale overserved first + real overserved second → DISRUPTIVE chosen on
     the real segment, `bets` non-empty.
   - Existing real-overserved and differentiated pins stay green (regression).
   Run the new pins; confirm they fail (zero-bet DISRUPTIVE returned) first.
3. GREEN in `packages/core/src/agentic_odi_core/strategy.py`:
   - `_Facts.of`: overserved filter requires non-empty `outcome_ids` and at
     least one id resolving to a stored outcome.
   - `_disruptive`: iterate overserved segments, take the first with
     non-empty resolved `owned`; otherwise return `None`.
4. QA: strategy tests; `ruff check` and `ruff format --check` on touched
   files; then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification to the PR body, regenerate the fenced
   diff summary with `pr_guards.py diff-summary --head-ref`, run
   `body-truth` (must print `body truth OK`), `gh pr edit`, `gh pr ready`.
