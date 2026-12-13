# Round 138 — future schema version silently opened — older Studio sidecar writes old tables into a newer `studio.db`

## The flaw

The shared migration runner returns success for a database newer than the
build (`migrations.py`, `migrate()`):

```python
start = current_version(connection)
target = max((step.version for step in migrations), default=0)
if start >= target:
    return start
```

`start == target` (already current) and `start > target` (written by a
newer build) are conflated: both return `start` as if the open succeeded.
The ODI store guards exactly this at boot (`intent_store.py`
`_refuse_future_version`, raising `SchemaVersionError` before any write);
the Studio store never got the guard, and its boot sequence makes the
silence destructive. Verified first-hand on `origin/main` (a `studio.db`
with `PRAGMA user_version=999` and a `future_only` table):

```
StudioMemory(future_db)  -> opened without refusal
user_version after open: 999
tables: ['brief', 'conversations', 'future_only', 'observations', 'shares',
         'sqlite_sequence', 'theses', 'turn_citations', 'turns']
```

Downgrade-open split-brain: an older sidecar opens a newer build's
`studio.db`, runs its old `_SCHEMA` (creating old, empty tables alongside
`future_only` — `memory.py` executes `_SCHEMA` *before* `migrate()`), and
writes conversations there, invisible to the newer build. Perceived data
loss plus two divergent histories in one file, with no error anywhere.

Screening: `migrations.py` is touched by zero of 137 prior round branches
(diff-screened). `studio/memory.py` is touched by 7 rounds (037, 080, 084,
089, 090, 106, 118), but none touches `user_version` handling, future-version
refusal, or the `migrate()` call ordering (grep screened).

## Root cause

The runner's early return treats "newer than target" as "already current".
Every protection the ODI store built around that distinction (read the
stamped version before any write; refuse with a typed `SchemaVersionError`
naming the path, both versions, and the upgrade command) exists only at
the intent-store call site — and the Studio call site not only omits the
pre-check, it mutates the file (WAL mode, then `_SCHEMA`) before the
runner is even reached.

## Decision

Refuse future versions at both seams, mirroring the intent store:

1. **Runner contract (`migrations.py` `migrate()`):** split the early
   return — `start == target` stays the documented no-op; `start > target`
   raises `SchemaVersionError` naming the label, found version, supported
   version, and `odi update` (per that error's documented message
   contract). Every current and future caller inherits the refusal.
2. **Studio boot (`memory.py`):** mirror `IntentStore` — after the
   integrity gate and *before* WAL switch or `_SCHEMA` execution, read
   `current_version` and refuse `> target` (max `STUDIO_MIGRATIONS`
   version) with a path-naming `SchemaVersionError`, leaving the future
   file byte-for-byte unchanged. The runner raise remains as the backstop
   for any other caller and for in-memory/direct `migrate()` use.

`SchemaVersionError` is a `StoreError`, not a `sqlite3.DatabaseError`, so
Studio's existing `except DatabaseError → StoreCorrupt` mapping does not
swallow it; the `except BaseException` arm closes the connection and
re-raises it intact.

## Atomic steps

1. RED pins: `migrate()` on a `user_version=999` connection raises
   `SchemaVersionError` (fewer/equal-version no-op unchanged);
   `StudioMemory` on a future-version file raises `SchemaVersionError`,
   with `user_version` and the table list byte-identical afterwards (no
   old tables created). Confirm silent open first.
2. GREEN in `migrations.py` (split the early return, typed refusal) and
   `memory.py` (pre-`_SCHEMA` future check after the integrity gate).
3. Run migrations + studio-memory suites + `ruff check`/`ruff format`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

`IntentStore._refuse_future_version`'s established pattern and message
shape, and the existing `SchemaVersionError` type. No new dependency.
