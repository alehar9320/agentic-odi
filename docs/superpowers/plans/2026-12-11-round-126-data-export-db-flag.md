# Round 126 — data export `--db` flag: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-126-data-export-db-flag-design.md`

Reuses: `path_cmd`'s configured-path idiom in the same file. No new helper,
no new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-126` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/cli/tests/test_data_export_snapshot.py` —
   - With env stores configured (odi value 1, studio value 2), invoke
     `--db <custom value 3> data export --store odi` → snapshot rows `[(3,)]`
     (flag beats env; pre-fix exports the env/default store).
   - Blank `--db ""` → falls back to the env-configured odi store `[(1,)]`.
   Run the new pins; confirm the flag pin fails first.
3. GREEN in `data.py` `export_cmd`: resolve the odi source exactly as
   `path_cmd` does — `configured = context.config().db_path`, then
   `Path(configured) if configured else default_odi_db_path()`. Studio
   branch unchanged.
4. QA: data export + data path suites; `ruff check` + `ruff format --check`;
   then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
