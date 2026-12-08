## Maintainer TL;DR
> External recipients can now open shared Studio links without the owner's bearer token. The `_AuthMiddleware` permits unauthenticated `GET /api/share/{token}` (single path segment) and all 401 responses now use the canonical `StudioError` shape with `request_id`, `suggestion`, and `retryable`.

## Summary of Changes
- **Core Logic:** Added `_is_public_share_read()` predicate to identify public share-read requests; modified `_AuthMiddleware.__call__` to pass through unauthenticated GET requests to `/api/share/{token}`; updated 401 response to use `StudioError` model with all required fields.
- **Targeted Scope:**
  - `apps/studio-api/src/agentic_odi_studio_api/app.py` — auth middleware and public share read predicate
  - `apps/studio-api/tests/test_studio_auth.py` — 8 new regression tests

## Linked Issues & Context
- Closes #1419

## Verification & Scoped Tests Executed
- [x] Ran targeted test: `pytest apps/studio-api/tests/test_studio_auth.py apps/studio-api/tests/test_studio_sharing.py -v` (41 tests pass)
- [x] Verified zero regressions in immediate module scope

## Safety & Risk Self-Assessment
- **Assigned Risk:** `risk:low`
- **Breaking Changes:** None — additive auth bypass for a specific read-only endpoint; 401 shape now matches existing API contract