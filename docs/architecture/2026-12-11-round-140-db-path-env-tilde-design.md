# Round 140 — DB-path env vars don't strip or expand `~` — quoted `~/…` or whitespace values silently select a different store per working directory

## The flaw

`default_odi_db_path` / `default_studio_db_path`
(`packages/core/src/agentic_odi_core/paths.py:47-49, 61-63`) — the single
path-resolution point both stores share — take the env value verbatim:

```python
configured = os.environ.get(ODI_DB_ENV)
if configured:
    return Path(configured)
```

Verified first-hand on `origin/main`:

```
AGENTIC_ODI_DB='~/custom.db'   -> ~/custom.db   absolute: False   (literal ./~/custom.db per cwd)
AGENTIC_ODI_DB='   '           -> '   '                       (a file named three spaces in the cwd)
AGENTIC_ODI_STUDIO_DB='~/…'    -> relative, same defect in the second resolver
```

A quoted `~/odi.db` — the form in `.env` files, systemd `Environment=`,
GUI configs, and Docker env_files, all contexts with no shell tilde
expansion (the docs themselves show `AGENTIC_ODI_STUDIO_DB=~/.agentic-odi/
studio-review.db`) — becomes a *relative* literal `./~/odi.db`, so each
working directory gets a different silent store: data apparently vanishing
between runs. A whitespace-only value (a common `.env` placeholder) becomes
a file literally named three spaces in the cwd. Sibling resolvers already
handle both: `recovery.backups_dir()` and the CLI `profile_path` call
`.expanduser()`, and `settings._raw()` strips surrounding whitespace and
treats blank as unset. This module — the canonical resolver — does neither.

Screening: `paths.py` is touched by zero of 139 prior round branches
(diff-screened). R56 (blank `--db ""`) guarded empty-string handling at the
factory/sqlite/CLI resolution points; whitespace-env trimming and tilde
expansion here were not addressed there.

## Root cause

Truthiness is the only validation: `if configured:` accepts any non-empty
string as a ready-made path. The value is never normalized the way every
sibling resolver already normalizes it — strip surrounding whitespace
(blank means unset, per `settings._raw`), then expand a leading `~`
(per `recovery.backups_dir` / CLI `profile_path`).

## Decision

Normalize at the single resolution point, identically in both functions —
via one shared helper so the two resolvers cannot drift apart again:

- Read the env value, `.strip()` it; empty-after-strip is unset and falls
  through to the existing default (exactly `settings._raw` semantics).
- Return `Path(stripped).expanduser()` for configured values: quoted
  `~/…` becomes the home-absolute path users meant; plain relative paths
  (`custom.db`) stay relative as today; interior spaces are preserved.
- Both `default_odi_db_path` and `default_studio_db_path` go through the
  helper; defaults and resolution order are otherwise unchanged.

## Atomic steps

1. RED pins in `packages/core/tests/test_default_db_path.py`: `~/custom.db`
   under a monkeypatched `HOME` resolves absolute to `$HOME/custom.db`;
   surrounding-whitespace value trims to the inner path; whitespace-only
   value falls back to the default under `HOME` — for both DB env vars.
   Confirm relative/spaces results first.
2. GREEN in `paths.py`: shared `_configured_path(env_name)` helper
   (strip → blank-unset → `expanduser()`), used by both resolvers.
3. Run path-resolution suite (and settings-adjacent suites the resolver
   feeds) + `ruff check`/`ruff format`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

`settings._raw`'s strip-or-unset semantics and `recovery.backups_dir`'s
`expanduser()` — the sibling normalizations this module was missing. No new
dependency.
