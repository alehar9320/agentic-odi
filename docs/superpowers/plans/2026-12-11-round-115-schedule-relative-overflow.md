# Round 115 — relative schedule overflow: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-115-schedule-relative-overflow-design.md`

Reuses: the module's existing `ValueError` invalid-schedule signal. No new
exception type, no new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-115` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_schedule.py` —
   - `compute_next_run("+999999999999d", now)` → `ValueError` "out of range"
     (timedelta construction overflow).
   - `compute_next_run("+500000000d500000000d", now)` → `ValueError`
     (component-sum overflow).
   - `compute_next_run("+10000000d", now)` → `ValueError` (datetime overflow).
   - `validate_schedule_expression("+999999999999d")` → `ValueError`.
   - `is_due("+999999999999d", last_run=now, now=now)` is `False` (no raise).
   - Regressions: `+2h` computes `now + 2h`; `+10000000000s` stays valid.
   Run the new pins; confirm they fail with bare `OverflowError` first.
3. GREEN: wrap the relative branch of `compute_next_run` in
   `try/except OverflowError`, raising
   `ValueError("relative schedule expression out of range: ...")` chained
   from the original. `_parse_relative` itself is unchanged.
4. QA: schedule tests; `ruff check` and `ruff format --check` on touched
   files; then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification to the PR body, regenerate the fenced
   diff summary with `pr_guards.py diff-summary --head-ref`, run
   `body-truth` (must print `body truth OK`), `gh pr edit`, `gh pr ready`.
