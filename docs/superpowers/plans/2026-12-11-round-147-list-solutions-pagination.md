# Round 147 — `list_solutions` pagination validation: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-147-list-solutions-pagination-design.md`

Reuses: the repositories' shared validated `page()` helper. No new
validation logic invented.

## Steps

1. Branch `opencode/2026-12-11-round-147` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_service.py` —
   - `list_solutions(limit=-1)` raises `ValueError` matching
     "limit must be >= 0".
   - `list_solutions(offset=-1)` raises `ValueError` matching
     "offset must be >= 0".
   - `list_solutions(limit=0)` returns `[]`.
   - Valid limit/offset windows unchanged (existing pins).
   Run the new pins; confirm silent mis-slicing first.
3. GREEN in `services.py`: import `page` from
   `agentic_odi_core.repository`; replace the manual offset/limit slicing
   in `list_solutions` with `return page(solutions, limit, offset)`.
4. QA: service suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
