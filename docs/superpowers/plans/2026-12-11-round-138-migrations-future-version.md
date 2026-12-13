# Round 138 — future schema version refusal: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-138-migrations-future-version-design.md`

Reuses: `IntentStore._refuse_future_version`'s pattern/message shape and the
existing `SchemaVersionError` type. No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-138` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins —
   - `packages/core/tests/test_migrations.py`: `migrate()` on a
     `user_version=999` connection raises `SchemaVersionError` (message
     names found/supported versions); equal-version no-op unchanged
     (existing pin).
   - `apps/studio-api/tests/test_studio_memory.py`: `StudioMemory` on a
     future-version file raises `SchemaVersionError`; `user_version` and
     table list byte-identical afterwards (no old tables created, no WAL
     switch).
   Run the new pins; confirm silent open first.
3. GREEN:
   - `migrations.py` `migrate()`: split the early return —
     `start == target` no-ops; `start > target` raises
     `SchemaVersionError` naming label/found/supported + `odi update`.
   - `memory.py` `StudioMemory.__init__`: after `ensure_intact` and before
     `journal_mode=WAL`/`executescript(_SCHEMA)`, read `current_version`
     and refuse `> max(STUDIO_MIGRATIONS)` with a path-naming
     `SchemaVersionError` (mirrors `IntentStore`).
4. QA: migrations + studio-memory suites; `ruff check` +
   `ruff format --check`; then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
