# Round 114 — cron `N/step` expansion: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-114-cron-single-step-expansion-design.md`

Reuses: existing `_parse_field` range/step machinery. No new file, no new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-114` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_schedule.py` —
   - `_parse_field("5/15", 0, 59) == {5, 20, 35, 50}`.
   - `_parse_field("2/3", 1, 31)` expands from 2 by 3 to the field max.
   - `compute_next_run("5/15 * * * *", ...)` cadence: :05 → :20 → :35.
   - Regressions: bare `"5"` stays `{5}`; `"*/15"` and `"5-50/15"` unchanged.
   Run the new pins; confirm `5/15` fails (`{5}`) before touching `schedule.py`.
3. GREEN: in `_parse_field`, remember whether an explicit `/step` was given;
   in the single-value branch set `end = hi` when a step is present, so the
   stride reaches the field maximum (Vixie/cronie + croniter semantics).
4. QA: schedule tests; `ruff check` and `ruff format --check` on touched
   files; then `uv run python scripts/verify.py --changed` (free caches
   first; document any disk/typecheck sandbox caveat honestly).
5. Deliver: append final verification to the PR body, regenerate the fenced
   diff summary with `pr_guards.py diff-summary --head-ref`, run
   `body-truth` (must print `body truth OK`), `gh pr edit`, `gh pr ready`.
   Brief CI poll only; never claim pending CI green.
