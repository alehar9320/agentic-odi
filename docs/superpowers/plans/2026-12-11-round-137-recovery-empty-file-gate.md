# Round 137 — recovery empty-file integrity gate: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-137-recovery-empty-file-gate-design.md`

Reuses: the gate's own missing-file refusal, extended to `st_size == 0` at
the shared `_integrity_ok` seam. No caller changes, no new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-137` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_recovery.py` —
   - `_integrity_ok` on a 0-byte file is `False`; on a real database `True`;
     on a missing path still `False`.
   - `restore_database` with an empty backup raises `ValueError` (existing
     integrity message), live rows intact, no `.pre-restore` written.
   - `snapshot_database` of an empty source raises `RuntimeError` and
     leaves no destination file.
   Run the new pins; confirm the empty file passes the gate first.
3. GREEN in `recovery.py` `_integrity_ok`: replace the `is_file()` guard
   with a `stat()` size check (`st_size == 0` or stat `OSError` → `False`)
   and require at least one table in `sqlite_master`;
   update the docstring to name the empty-file case. Integrity-row check
   unchanged.
4. QA: recovery + integrity suites; `ruff check` + `ruff format --check`;
   then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
