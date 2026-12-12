# Round 128 — ui_spec non-finite validation: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-128-ui-spec-nonfinite-design.md`

Reuses: the branch's problem-string contract and optional-prop tolerance
policy. Stdlib `math` only.

## Steps

1. Branch `opencode/2026-12-11-round-128` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/studio-api/tests/test_studio_ui_spec.py`
   (`import math`) —
   - Required NaN score via `_outcome(importance=nan)` → problem containing
     "finite" (pre-fix: passes as `None`).
   - Required integer prop with `inf`/`-inf`/`nan` on a purpose-built
     catalog → finite problem, no crash (pre-fix: `OverflowError`/`ValueError`).
   - Optional integer `inf` → no crash, tolerated (`None`).
   - Regressions: finite integral float accepted as integer, fractional
     rejected, bounds still enforced.
   Run the new pins; confirm NaN-passes/crash first.
3. GREEN in `ui_spec.py`: in the number/integer branch, after `_is_number`,
   reject non-finite floats (`math.isfinite`) with
   `` `{path}` must be a finite number ``; replace the
   `float(value) != int(value)` integer check with
   `isinstance(value, float) and not value.is_integer()`.
4. QA: ui_spec suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
