# Round 145 — corrupt settings fail-closed: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-145-settings-corrupt-reset-design.md`

Reuses: R124's fail-closed shape check for JSON stores and core
`ConfigurationError`. No new error type, no new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-145` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/studio-api/tests/test_studio_settings.py` —
   - Torn JSON with salvageable fields: construction raises
     `ConfigurationError` naming the path; file bytes untouched.
   - Non-object JSON (`["not", "a", "dict"]`): same refusal.
   - `update()` after external corruption of the file: raises
     `ConfigurationError`, corrupt bytes intact (no overwrite).
   - Missing/empty file still reads defaults (existing pin narrowed to a
     truly empty file).
   Run the new pins; confirm silent reset first.
3. GREEN in `studio/settings.py`: `_read` distinguishes missing/empty
   (`{}`) from corrupt/non-dict/unreadable (`ConfigurationError` naming
   the path); `update()` re-validates via `_read()` before writing.
4. QA: settings + secrets suites; `ruff check` + `ruff format --check`;
   then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
