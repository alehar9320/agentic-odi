# Round 124 — secrets non-object store: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-124-secrets-nonobject-store-design.md`

Reuses: the sibling settings store's `isinstance(parsed, dict)` idiom in
this module's fail-closed `SecretStoreError` contract. No new exception
type, no new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-124` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/studio-api/tests/test_studio_secrets.py` —
   - Parametrized non-object payloads (`["not","a","dict"]`, `"just a
     string"`, `42`, `null`) written to the store: `load_model_key`,
     `model_key_status`, and `set_model_key` each raise `SecretStoreError`.
   - Route pin: non-object store → GET and PUT `/api/settings/model-key`
     fail closed (500), no traceback leak.
   Run the new pins; confirm they raise `AttributeError`/`TypeError` first.
3. GREEN in `secrets.py` `_read`: require `isinstance(parsed, dict)`, else
   raise `SecretStoreError("The secret store could not be read.")`. Missing
   file still reads `{}`.
4. QA: secrets suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
