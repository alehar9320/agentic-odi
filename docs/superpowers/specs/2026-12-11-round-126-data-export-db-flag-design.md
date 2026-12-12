# Round 126 — `odi data export` silently exports the wrong database when `--db` is given

## The flaw

`export_cmd` (`apps/cli/src/agentic_odi_cli/data.py:96`) resolves the ODI
snapshot source as `default_odi_db_path()` directly, ignoring the global
`--db` option entirely. Its sibling `path_cmd` in the same file (lines
42-43) resolves the configured path first:

```python
configured = context.config().db_path
odi = Path(configured) if configured else default_odi_db_path()
```

Verified first-hand on `origin/main`:

```
--db <custom.db with marker table t> data export --store odi --out out.db
  -> exit 0, "Exported odi snapshot to out.db"
  -> out.db tables: events, sqlite_sequence, sync_state   (the DEFAULT store)
  -> custom marker table present: False
--db <same> data path --json
  -> "odi_db": "<custom.db>", "odi_source": "--db"          (correct)
```

The export command is the backup path. A user who runs
`agentic-odi --db ~/work.db data export --store odi --out backup.db` gets
exit 0 and a snapshot of the *default* store instead — then may delete the
custom file believing it is backed up. Silent wrong-result with data-loss
consequences, from the one command whose entire job is copying the right
bytes. Every other command (and `path_cmd` in this very file) honours the
configured path; export alone does not. The env-var path happens to work
because `default_odi_db_path()` itself consults `AGENTIC_ODI_DB`, which is
why the existing snapshot tests (env-configured stores) never caught it.

Screening: `data.py` is touched by zero of 125 prior round branches
(diff-screened). No prior round changed export source resolution.

## Root cause

`export_cmd` was written against the default-resolution helper instead of
the CLI's configured-path seam. The `--db` flag lands in
`context.config().db_path` via the global callback; any command that reads
`default_odi_db_path()` directly bypasses the flag (while still seeing the
env var, inside the helper) — a half-working resolution that looks correct
in every env-based test.

## Decision

Mirror `path_cmd`'s resolution for the `odi` store in `export_cmd`:

```python
configured = context.config().db_path
odi_source = Path(configured) if configured else default_odi_db_path()
source = odi_source if store == "odi" else default_studio_db_path()
```

The falsy-configured branch preserves both existing behaviors: no flag →
env/default resolution inside the helper, and a blank `--db ""` falls back
the same way `path_cmd` (and the other resolution points) already treat it.
The `studio` store is unchanged (there is no studio `--db` flag; its
resolution already matches `path_cmd`).

## Atomic steps

1. RED pins in `apps/cli/tests/test_data_export_snapshot.py`: with env
   stores configured (values 1/2), `--db <custom value 3>` export →
   snapshot rows `[(3,)]` (flag beats env); blank `--db ""` falls back to
   the env-configured store `[(1,)]`. Existing env-based pins stay green.
2. Apply the `path_cmd` configured-path idiom to `export_cmd`'s odi source.
3. Run data export/path suites + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

`path_cmd`'s resolution idiom in the same file — the one place that already
gets precedence right. No new helper, no new dependency.
