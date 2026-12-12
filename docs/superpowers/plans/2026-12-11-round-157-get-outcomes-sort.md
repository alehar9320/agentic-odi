# Round 157 plan — get_outcomes sort forwarding

1. Screen prior round diffs touching `_get_outcomes`/`sort` in
   `apps/cli/src/agentic_odi_cli/backend.py`: no round branch changes the
   handler's sort handling.
2. Verify first-hand: backend insertion order differs from service;
   insertion+limit returns the wrong subset; bogus sort silently accepted
   locally, `ValueError` from the service.
3. Open branch `opencode/2026-12-11-round-157` from `origin/main`; land
   this spec/plan and a draft PR before any code change.
4. RED: add pins to `apps/cli/tests/test_backend.py` — insertion order,
   insertion+limit subset, bogus-sort `BackendError`. Watch them fail.
5. GREEN: forward `sort` in `_get_outcomes`; wrap service `ValueError`
   into `BackendError`.
6. Run the pins plus the backend suite; `ruff check`/`ruff format`.
7. `uv run python scripts/verify.py --changed`; record outcome honestly.
8. `pr_guards.py diff-summary` + `body-truth`, update PR body, mark ready.
