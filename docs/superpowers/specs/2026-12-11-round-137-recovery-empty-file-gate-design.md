# Round 137 — empty (0-byte) file passes the backup integrity gate — `restore_database` clobbers the live store with nothing

## The flaw

`_integrity_ok` (`packages/core/src/agentic_odi_core/recovery.py:217-232`)
correctly refuses a *missing* file (its docstring names why: SQLite would
create-and-report-ok an empty DB, letting a restore clobber the live store
with nothing) — but an *existing* 0-byte file takes the identical path:
`PRAGMA integrity_check` on an empty file returns one `ok` row, and that
single row is the whole test. Verified first-hand on `origin/main`:

```
_integrity_ok(empty_file)   -> True
_integrity_ok(missing_file) -> False
restore_database(empty_file, live_db_with_row_42) -> returns safety path (success)
live tables after restore: []        (live store replaced by a zero-byte file)
```

A truncated-to-zero, `touch`ed, or placeholder backup file — all realistic
shapes of a damaged backup — silently destroys the live store while being
reported as a successful restore. The same gate also blesses empty
*snapshots*: `backup_database` (`:265`) and `snapshot_database` (`:307`)
verify their freshly written destination through the same helper, so
backing up an empty source produces an "empty but verified" backup file —
after which pruning can delete older *good* backups in favor of it.

Screening: `recovery.py`'s `_integrity_ok` semantics are changed by no prior
round (R135 touched only `restore_database` ordering/rollback in the same
file; its diff does not alter the gate). Distinct flaw, same file, next
round in the same seam — no loop: R135 guarded *where* restore writes,
this round guards *what counts as a database at all*.

## Root cause

Existence is checked, emptiness is not. The missing-file guard exists
precisely because an empty SQLite file reports `ok`, but the guard tests
`is_file()` rather than the property that actually matters — the file must
contain a database (a SQLite database file is never 0 bytes once
initialized: the header occupies the first page). A pre-existing 0-byte
file slips past the existence check into the identical create-and-report-ok
path the docstring warns about.

## Decision

Require non-emptiness inside `_integrity_ok` itself — the single seam all
three callers (backup verify `:265`, snapshot verify `:307`, restore gate
`:322` and post-copy verify `:355`) already share:

- Replace the `is_file()` guard with a `stat()` size check:
  `st_size == 0` (or any `OSError` stat-ing, including missing) → `False`;
  an integrity-passing file holding no table is likewise not a database for
  this gate (the backup API materializes a 4096-byte, table-less file from
  an empty source, which the size check alone would bless).
- Everything else is unchanged: the `integrity_check` `ok` row is still
  required, garbage files still fail via `DatabaseError`, and every real
  database file (any initialized SQLite DB is at least one page) passes
  exactly as today.
- Update the docstring to name the empty-file case alongside missing.

No caller changes needed: restore refuses an empty backup with its existing
`ValueError`, snapshot/backup raise their existing `RuntimeError` and
remove the empty destination — all now reachable for 0-byte inputs instead
of blessing them.

## Atomic steps

1. RED pins in `packages/core/tests/test_recovery.py`: `_integrity_ok` on a
   0-byte file is `False` (and on a real DB still `True`); `restore_database`
   with an empty backup raises `ValueError` and leaves live rows and WAL
   untouched with no `.pre-restore` written; `snapshot_database` of an
   empty source raises `RuntimeError` and leaves no destination. Confirm
   the gate passes empty files first.
2. GREEN in `recovery.py`: size guard in `_integrity_ok` (+ docstring).
3. Run recovery + integrity suites + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The gate's own existing missing-file refusal, extended from existence to
the property it was always standing in for (contains a database). No new
dependency.
