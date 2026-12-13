# Round 135 — restore same-file refusal + copy-failure rollback: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-135-restore-samefile-rollback-design.md`

Reuses: the function's safety-copy/rollback machinery and
`snapshot_database`'s refuse-first posture. No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-135` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_recovery.py` —
   - Same-file restore (backup is the live DB, WAL present) →
     `ValueError` matching "live database"; WAL bytes unchanged, no
     `.pre-restore` written, rows intact.
   - Simulated `copy2` failure on the backup→live copy (monkeypatched
     `shutil.copy2` raising `OSError` only for that pair) → original error
     propagates, live rows and WAL/SHM bytes restored from safety.
   Run the new pins; confirm they fail first (stranded WAL / `SameFileError`
   after unlink).
3. GREEN in `recovery.py` `restore_database`: refuse same-file
   (`resolve()` equality or `os.path.samefile`) before the safety copy;
   extract the rollback (safety DB + sidecars + mode) into one helper used
   by both the copy-failure path (wrap `copy2(bpath, db)`, roll back,
   re-raise) and the existing integrity-failure path.
4. QA: recovery + integrity suites; `ruff check` + `ruff format --check`;
   then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
