# Round 140 — DB-path env normalization: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-140-db-path-env-tilde-design.md`

Reuses: `settings._raw` strip-or-unset semantics and
`recovery.backups_dir`'s `expanduser()`. No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-140` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_default_db_path.py` —
   - `AGENTIC_ODI_DB="~/custom.db"` under monkeypatched `HOME` resolves to
     `$HOME/custom.db` (absolute).
   - Surrounding-whitespace value trims to the inner path (interior spaces
     preserved).
   - Whitespace-only value falls back to the default under `HOME`.
   - Same tilde/blank behavior for `AGENTIC_ODI_STUDIO_DB` via
     `default_studio_db_path`.
   Run the new pins; confirm relative/spaces results first.
3. GREEN in `paths.py`: shared `_configured_path(env_name)` helper —
   `(os.environ.get(...) or "").strip()`, empty → `None`, else
   `Path(...).expanduser()` — used by both `default_odi_db_path` and
   `default_studio_db_path`.
4. QA: path-resolution suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
