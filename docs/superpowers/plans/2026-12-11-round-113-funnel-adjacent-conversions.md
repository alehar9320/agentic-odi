# Round 113 — `adjacent_conversions` hardening: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-113-funnel-adjacent-conversions-design.md`

Reuses: fail-loud `ValueError` idiom (Rounds 96/112); absent=zero semantics
already defined by `stats()`. No new file, no new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-113` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_funnel.py` —
   - `adjacent_conversions({})` → four rows, all counts 0, conversions `None`.
   - Partial `{"launch": {"counts": 3}}` → first row 3→0 conversion `0.0`,
     remaining rows blank.
   - `adjacent_conversions(None)` → all-zero rows (None summary = empty).
   - Missing `counts` key / `None` entry → treated as 0.
   - Explicit `counts=None`, bool, negative, non-integral float (`2.5`),
     string (`"3"`), non-mapping entry, non-mapping summary → `ValueError`
     naming the step.
   - Integral float `2.0` accepted as 2.
   - Complete `stats()` summary regression (existing pins must stay green).
   Run the new tests; confirm they fail for the right reason (KeyError /
   TypeError / silent laundering) before touching `funnel.py`.
3. GREEN: add `_count_for(summary, name)` helper in
   `packages/core/src/agentic_odi_core/funnel.py` and route both
   `pairwise(FUNNEL_NAMES)` lookups through it. Absent → 0; present-but-invalid
   → `ValueError`. No signature change.
4. QA: funnel tests + CLI funnel tests; `ruff check` and
   `ruff format --check` on touched files; then
   `uv run python scripts/verify.py --changed` (free `/tmp/pytest-of-agent`
   and caches first; document any disk/typecheck sandbox caveat honestly).
5. Deliver: append final verification to the PR body, regenerate the fenced
   diff summary with `pr_guards.py diff-summary --head-ref`, run
   `body-truth` (must print `body truth OK`), `gh pr edit`, `gh pr ready`.
   Brief CI poll only; never claim pending CI green.
