# Round 155 — marketplace malformed payloads crash the discovery feed

## Flaw

`MarketplaceService.search` promises a three-step degradation (live →
on-disk cache → built-in presets) so the connector shelf is never empty
because a third party is down. That promise breaks on shape-malformed
upstream JSON. Verified first-hand against injected fetchers:

- Top-level payload is a JSON list: `payload.get` raises `AttributeError`,
  which propagates through `MarketplaceService.search` (its fallback tuple
  covers only `MarketplaceUnavailable`/`OSError`/`ValueError`).
- `{"servers": null}` raises `TypeError`; `{"servers": "nope"}` and a string
  record raise `AttributeError` inside record normalization.
- A string `repository` field raises `AttributeError`.
- `DockerTrustIndex.load` raises `AttributeError` on a list payload
  (masked in search only because `lookup` swallows all exceptions).
- `MarketplaceCache.read` raises `ValueError`/`TypeError` on a non-numeric
  `fetched_at`, crashing the fallback path itself when the cache file is
  corrupt.

Invalid JSON / invalid UTF-8 currently fall back only by accident, because
`JSONDecodeError`/`UnicodeDecodeError` happen to subclass `ValueError`.

## Root cause

Remote JSON is consumed as if its envelope, record, and sub-object shapes
were contractual, at three boundaries (registry provider, Docker trust
index, cache read), and the service fallback tuple does not cover the
exception types shape mismatches actually raise.

## Fix

Boundary shape-guards, all raising the existing `MarketplaceUnavailable`
(or returning `None` for the cache):

1. `_decode_json_object` — decode + parse, requiring a JSON object;
   decode/parse errors and non-object payloads become
   `MarketplaceUnavailable`.
2. `_payload_records` — the named key (`servers`/`results`) must be a list
   when present, else `MarketplaceUnavailable`.
3. Record normalization tolerates bad individual records: non-dict
   record/server/remote/package/header/repository values are skipped or
   treated as absent instead of raising; non-string `title`/`repository`/
   `docs` become `None`.
4. `MarketplaceCache.read` validates `fetched_at` as a finite number;
   anything else is a cache miss (`None`).
5. `MarketplaceService.search` widens its fallback tuple with
   `TypeError`/`AttributeError` so any residual provider shape crash still
   degrades to cache/presets.

Rejected: catching bare `Exception` around provider search (hides real
bugs outside the data boundary) and failing the whole feed for one bad
record (the shelf degrades per-record instead).

## Verification

- Pins in `packages/connectors/tests/test_marketplace.py`: malformed
  envelopes raise `MarketplaceUnavailable` from the provider; a feed with
  one bad record still returns the valid listing; the service falls back
  to presets on a malformed payload; a corrupt-cache `fetched_at` reads as
  a miss.
- `uv run python scripts/verify.py --changed`.

## Reuse

Reuse rung: existing pattern. `MarketplaceUnavailable` is the established
operator-facing failure type, `lookup`'s never-break-search precedent
covers the trust index, and the cache already returns `None` for corrupt
content. One small shared decode helper replaces two duplicated
`json.loads(body.decode(...))` sites; no new file or dependency.
