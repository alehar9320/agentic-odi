# Round 133 — settings partial-write atomicity: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-133-settings-partial-write-design.md`

Reuses: the handler's existing 422/500 surfaces and `StudioSettings`'
public `redacted()`/`update()` pair as snapshot/restore seam. No new
endpoint, no new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-133` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/studio-api/tests/test_studio_settings.py` —
   - Seed `base_url=http://original.example/v1`, then POST
     `{"base_url": "http://changed.example/v1", "api_key": ""}` → 422 and
     stored `base_url` still the original.
   - Seed original `base_url`, make the secret store unwritable (blocker
     file at the profile dir), POST changed `base_url` + valid key → 500
     and stored `base_url` still the original (rollback).
   Run the new pins; confirm both fail (partial persist) first.
3. GREEN in `router.py` `post_settings`: strip/validate the supplied key
   before any persistence (existing 422 on empty); snapshot
   `settings.redacted()` before `update(values)`; on `SecretStoreError`
   from `set_model_key`, `update(previous)` to roll back, then raise the
   existing 500.
4. QA: settings + secrets suites; `ruff check` + `ruff format --check`;
   then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
