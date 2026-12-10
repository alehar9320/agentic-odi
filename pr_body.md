## Maintainer TL;DR
> Share links now work for external recipients without the owner's bearer token. The 401 response format is standardized to the canonical StudioError shape across all /api routes.

## Summary of Changes
- **Core Logic:** 
  - Added `_is_public_share_read()` predicate to identify unauthenticated GET/HEAD requests to `/api/share/<token>` (single path segment only, not `/api/shares`, `/api/share`, or nested paths)
  - Updated `_AuthMiddleware` to pass through public share reads without requiring the owner's bearer token
  - Standardized 401 responses to use `StudioError` with `UNAUTHORIZED` code, suggestion, `retryable=false`, and `request_id`
  - Added `X-Request-ID` header to 401 responses for traceability

- **Targeted Scope:** 
  - `apps/studio-api/src/agentic_odi_studio_api/app.py` — middleware logic and public share predicate
  - `apps/studio-api/tests/test_studio_auth.py` — 7 new tests covering unauthenticated share access and 401 format

## Linked Issues & Context
- Closes #1419

## Verification & Scoped Tests Executed
- [x] Ran targeted test: `uv run pytest apps/studio-api/tests/test_studio_auth.py apps/studio-api/tests/test_studio_sharing.py` (Pass - 41 tests)
- [x] Ran full studio-api suite: `uv run pytest apps/studio-api/tests/` (Pass - 621 tests)
- [x] Verified zero regressions in immediate module scope

## Safety & Risk Self-Assessment
- **Assigned Risk:** `risk:low`
- **Breaking Changes:** None — only adds a new unauthenticated path and standardizes an existing error format; all previously authenticated routes remain authenticated