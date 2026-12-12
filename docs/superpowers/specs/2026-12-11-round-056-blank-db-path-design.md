# Round 56 — blank `--db ""` silently writes to SQLite's anonymous temp DB: success reported, data gone, `store` reports a different file

## The flaw

Every CLI command accepts a global `--db` path. An empty value
(`odi --db "" jobs add …`, the classic automation footgun
`--db "$DB"` with `DB` unset) flows unchecked through all three store
construction layers:

- `SQLiteRepository.__init__` defaults only when `db_path is None`
  (`sqlite_repository.py:86-95`); `""` flows to
  `IntentStore("")` → `sqlite3.connect("")`, which SQLite treats as a
  **private temporary database deleted on close**.
- `factory.build_repository("")` likewise passes `""` through
  (its `:memory:` special-case doesn't catch blank).

Verified first-hand on `origin/main` (40aa5cdd9):

```
build_repository(""): add_job succeeds; reopen -> []
SQLiteRepository(""): db_path == '', writes succeed in-memory only
```

User-visible shape (scout repro, CLI): `odi --db "" jobs add` prints
"Job created: …", the next `odi --db "" jobs list` shows nothing, and
`odi --db "" store` cheerfully reports
`store: ~/.agentic-odi/odi.db` — a file that was never written —
because `store_cmd` resolves `config().db_path or default_odi_db_path()`
(cli.py:455), mapping blank back to the default the writes never touched.
`scripts/gen_corpus.py --out ""` is the same sink (prints "Wrote … to "
+ digest, persists nothing).

Screened: rounds 19/21/22/24/27 touched these files' replay/validation/
locking paths, none their path-defaulting; no round rejected blank paths.

## Root cause

`None`-means-default was implemented as an identity check at each layer,
but `""` is the other natural encoding of "unset" from shells/env
substitution (`--db "$DB"`, config templating), and no layer treats
present-but-blank as the configuration error it is. SQLite's
empty-string-means-anonymous-temp semantics then convert the omission
into silent data loss with success reporting — the worst failure mode
for a store-selection option, and a direct violation of the invariant
the `store` command's own docstring states ("Opens the store through
the same path every command uses… a refusal here is the refusal a user
would hit elsewhere"): report and write consult *different* resolutions
of blank.

## Why it matters

Silent data loss on a plausible automation mistake, plus a diagnostic
command that actively misleads (`store` naming a file the writes never
touched). The fix is one validation repeated at the three construction
boundaries every entry point already funnels through.

## Decision

Reject blank paths fail-loudly at every construction boundary:

1. **`SQLiteRepository`**: `db_path is not None and not str(db_path).strip()`
   → raise domain `ValidationError` naming the remedy (pass a file path,
   `":memory:"`, or omit for the default). Whitespace-only counts as
   blank; a path with surrounding spaces but real content is untouched.
2. **`IntentStore`**: same guard on its `db_path` (its default
   `"intent_store.db"` is unaffected) — direct users of the event store
   get the same protection instead of an anonymous database.
3. **`build_repository`** (factory): same guard before resolution, so
   factory callers (CLI backend, gen_corpus probe via repository) fail
   with the same named error rather than a downstream surprise.
4. **CLI `store` command**: resolve blank explicitly — `configured is
   not None` no longer falls through `or default`; a blank configured
   path flows into `SQLiteRepository`, whose refusal `store_cmd`
   already surfaces verbatim with exit 1 ("a refusal here is the refusal
   a user would hit elsewhere" becomes literally true for blank too).
   Writes and the report then agree by construction: both refuse.

`AGENTIC_ODI_DB=""` env handling is unchanged: `default_odi_db_path`
already treats empty env as unset (documented resolution order), which
is correct for an *environment* default; the bug is an *explicit*
blank option being silently reinterpreted per-callsite.

## Non-goals

- No change to `None`→default resolution, `:memory:` semantics, or env
  blank-as-unset behavior in `paths.default_odi_db_path`.
- No CLI-wide option validation framework — the guard lives at the
  store-construction boundary every path already funnels through, plus
  the one report site that bypassed it with `or`.
- No change to whitespace-preserved legitimate paths (only
  all-whitespace/empty is rejected).

## Reuse

- Domain `ValidationError` (already a `ValueError` subclass and an
  `OdiError`, so CLI `LocalBackend.call`'s existing OdiError mapping and
  `store_cmd`'s verbatim-surface handler both work unchanged).
- The `db_path is None` defaulting idiom at each of the three sites —
  extended with the blank check beside it, same shape.
- `store_cmd`'s existing "open through the same path" structure — only
  its defaulting expression changes.
- No new dependency; provenance n/a.
