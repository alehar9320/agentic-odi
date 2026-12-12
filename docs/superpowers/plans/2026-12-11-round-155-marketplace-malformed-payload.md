# Round 155 plan — marketplace malformed payloads

1. Screen prior round diffs touching
   `packages/connectors/src/agentic_odi_connectors/marketplace.py`
   (rounds 006/012/013/015/041/095): none adds payload-shape handling.
2. Verify first-hand with injected fetchers: list payload →
   `AttributeError`; `servers: null` → `TypeError`; string record /
   string repository → `AttributeError`; service propagates instead of
   falling back; cache `fetched_at: "soon"` → `ValueError`.
3. Open branch `opencode/2026-12-11-round-155` from `origin/main`; land
   this spec/plan and a draft PR before any code change.
4. RED: add pins to `packages/connectors/tests/test_marketplace.py` —
   (a) provider raises `MarketplaceUnavailable` for non-object payload and
   non-list `servers`; (b) one bad record does not sink a valid listing;
   (c) service falls back to presets on a malformed payload;
   (d) corrupt cache `fetched_at` reads as `None`.
5. GREEN: add `_decode_json_object`/`_payload_records` helpers; guard
   `listing_from_registry_record` sub-shapes; use the helpers in
   `DockerTrustIndex.load`; validate `fetched_at` in `MarketplaceCache.read`;
   widen `MarketplaceService.search` fallback with
   `TypeError`/`AttributeError`.
6. Run the pins plus the full marketplace/connectors suites; `ruff check`
   and `ruff format` on touched paths.
7. `uv run python scripts/verify.py --changed`; record the outcome honestly
   in the PR body.
8. `pr_guards.py diff-summary` + `body-truth`, update the PR body with final
   verification, mark ready for review.
