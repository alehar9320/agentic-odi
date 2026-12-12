# Round 133 — `POST /api/settings` persists changes before rejecting an empty model key (partial write on a 422)

## The flaw

`post_settings` (`apps/studio-api/.../studio/router.py`, `post_settings`)
persists the connection fields **before** validating the supplied model
key. The handler pops `api_key` out of the payload, calls
`_settings(request).update(values)` (which writes `studio.json`), and only
then strips the key and rejects it if empty. Verified first-hand on
`origin/main` with a TestClient:

```
POST /api/settings {"base_url": "http://changed.example/v1", "api_key": ""}
  -> 422 "A model key cannot be empty."
GET /api/settings -> base_url == "http://changed.example/v1"   (persisted despite the rejection)
```

A request the API reports as rejected has already retargeted the sidecar's
persisted provider endpoint. Settings forms that always submit the key
field (blank when rotating nothing) see an error on every save while their
other changes silently take effect — the user cannot tell which edits
landed. The same ordering flaw has a second edge: when the key is valid but
`set_model_key` then fails (`SecretStoreError` → 500), the settings update
has already been persisted, so the failed request is again partially
applied.

Screening: `router.py` is touched by R008 (`_with_stored_key` sentinel),
R009 (save_config echo), R015 (async marketplace/connectors), and R118
(`patch_conversation` mapping) — none touches `post_settings` ordering
(diff-grep screened). The existing empty-key pin
(`test_an_empty_key_is_rejected_and_the_stored_one_kept`) sends only
`api_key`, so the partial write of sibling fields is invisible to it.

## Root cause

Write-before-validate ordering: persistence is sequenced ahead of the one
validation that can reject the request, and there is no compensating action
when the later secret-store write fails. Validation and persistence were
ordered by code layout (values first, key second) rather than by atomicity
(the request either applies both stores or neither).

## Decision

Make the handler atomic across its two stores, using only existing public
seams:

1. Validate the supplied key first: strip it and reject empty with the
   existing 422 `StudioHTTPError` **before** any persistence.
2. Snapshot the current settings via the public `redacted()` view, then
   `update(values)` as today.
3. If `set_model_key` fails with `SecretStoreError`, restore the snapshot
   with `update(previous)` before raising the existing 500 — the request
   leaves both stores exactly as it found them.

`update()` only applies `CONFIG_FIELDS` present in its argument, so
restoring from the `redacted()` snapshot (which also carries the
`has_api_key`/`masked` annotations) restores every connection field to its
prior value; previously-unset fields come back as `""`, which is how
`redacted()` already reports them. Success paths (no key, valid key) are
behavior-identical.

## Atomic steps

1. RED pins in `apps/studio-api/tests/test_studio_settings.py`: empty-key
   POST with a changed `base_url` → 422 and stored `base_url` unchanged;
   valid-key POST against an unwritable secret store → 500 and stored
   `base_url` unchanged (rollback). Confirm both fail first (partial
   persist).
2. GREEN in `router.py` `post_settings`: validate-before-persist plus
   snapshot/rollback around `set_model_key`.
3. Run settings + secrets suites + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The handler's existing error surfaces (422 validation / 500 fail-closed)
and `StudioSettings`' public `redacted()`/`update()` pair as the
snapshot/restore seam. No new endpoint, no new dependency.
