# Round 135 — `restore_database` deletes the live WAL/SHM before the copy that can fail — committed data stranded, DB unreadable

## The flaw

`restore_database`
(`packages/core/src/agentic_odi_core/recovery.py:314-368`) performs its
destructive steps **before** the operation that can refuse or fail:

1. Copy live DB + sidecars to the `.pre-restore` safety backup (334-340).
2. Unlink the live `-wal`/`-shm`/`-journal` sidecars (342-345) — where
   committed, uncheckpointed transactions live.
3. `shutil.copy2(bpath, db)` (348) — which raises `SameFileError` when the
   backup *is* the live database (restoring a file onto itself, or via a
   symlink/hardlink alias), and can fail mid-copy on disk-full.

There is no same-file refusal (unlike `snapshot_database:290-291`, which
refuses an existing destination), and the rollback at lines 355-366 covers
only post-copy *verification* failure — a `copy2` failure gets no rollback
at all. Verified first-hand on `origin/main` (WAL-mode DB, one checkpointed
row, one row only in the WAL, connection still open):

```
restore_database(db, str(db))
  -> SameFileError: odi.db and odi.db are the same file
after: wal exists = False | safety wal exists = True
fresh connection -> OperationalError: disk I/O error
```

The retry-safety copy preserves the WAL bytes, but the live store is left
unreadable and the uncheckpointed transactions stranded in
`odi.db.pre-restore-wal` — recovery now requires manual file surgery on the
exact files restore was supposed to manage. The same hole applies to any
`copy2` failure (disk full mid-copy leaves a truncated live DB with its
sidecars already unlinked and no rollback).

Screening: `recovery.py` is touched by zero of 134 prior round branches
(diff-screened). No prior round changed `restore_database` ordering.

## Root cause

Destructive sequencing without a guard or a compensating path: identity of
source and destination is never checked before the point of no return, and
the rollback that exists for one failure mode (post-copy integrity) was
never extended to the copy itself. The safety backup is taken first — the
right instinct — but nothing ever *restores from it* when the copy step
fails, and the sidecars are deleted before the step that needs them gone
has succeeded.

## Decision

Two symmetric guards, reusing the function's own safety machinery:

1. **Refuse same-file before touching anything.** After the integrity
   check, if the resolved backup path equals the resolved DB path, or both
   exist and `os.path.samefile` says they are the same inode (hardlink
   alias), raise
   `ValueError(f"backup is the live database: {bpath}")` — before the
   safety copy, before any unlink. Restoring a database onto itself is a
   no-op request mistyped as a restore; refusing it loudly is the correct
   outcome (mirrors `snapshot_database`'s refuse-the-destructive-target
   posture).
2. **Roll back on copy failure, same as on verification failure.** Extract
   the existing rollback (copy safety DB + sidecars back, restore mode)
   into one local helper used by both paths: wrap `copy2(bpath, db)` so
   any exception rolls back from the safety copy and then re-raises the
   original error. The post-copy integrity path calls the same helper and
   raises its existing `RuntimeError` unchanged.

Failures *before* the unlink step (safety-copy failures) already leave the
live DB untouched and need no rollback. Success paths, safety-file naming,
mode restoration, and sidecar cleanup on success are byte-identical.

## Atomic steps

1. RED pins in `packages/core/tests/test_recovery.py`: same-file restore
   (backup is the live DB, WAL present) refused with `ValueError` naming
   the live database, WAL still present, no `.pre-restore` written, rows
   intact; simulated `copy2` failure on the backup→live copy → original
   error propagates, live rows and WAL restored from safety. Confirm both
   fail first (stranded WAL / `SameFileError` after unlink).
2. GREEN in `recovery.py`: same-file refusal before the safety copy;
   shared rollback helper around the copy step and the integrity step.
3. Run recovery + integrity suites + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The function's existing safety-copy/rollback machinery and
`snapshot_database`'s refuse-first posture. No new dependency.
