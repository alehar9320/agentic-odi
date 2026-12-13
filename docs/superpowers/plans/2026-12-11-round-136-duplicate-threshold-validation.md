# Round 136 — duplicate threshold validation: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-136-duplicate-threshold-validation-design.md`

Reuses: the MCP layer's existing contract wording and the local backend's
neighboring `ValueError → BackendError` translation. No new seam.

## Steps

1. Branch `opencode/2026-12-11-round-136` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_similarity.py` —
   out-of-contract thresholds (2.0, −1.0, NaN, ±Inf) raise `ValueError`
   matching "between 0 and 1"; boundary thresholds 0.0/1.0 and the default
   behave as today. Confirm silent degeneration first.
3. GREEN:
   - `similarity.py`: guard `0.0 <= threshold <= 1.0` at the top of
     `find_duplicate_groups`, raising
     `ValueError("threshold must be between 0 and 1")`.
   - `backend.py` `_suggest_duplicate_candidates`: translate `ValueError`
     to `BackendError(str(exc))` like neighboring handlers, so the CLI
     renders the clean one-line error via `run_tool`.
4. QA: similarity + interviews CLI suites; `ruff check` +
   `ruff format --check`; then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
