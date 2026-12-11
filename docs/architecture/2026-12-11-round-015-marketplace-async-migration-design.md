# Round 15 design: migrate the marketplace fetcher onto the canonical async client

**Status:** approved by the round directive (next queued flaw; the
`install.sh` alternative depends on round 7's still-unpushed release-signing
workflow commit and on a minisign binary existing on user machines, so
marketplace adoption — fully implementable now — is this round's choice).
Fresh branch from `origin/main`; PRs #1448–#1465 screened.

## Screening

Round 12 hardened this fetcher in place on its branch (scheme-safe
redirect handler + bounded reads, unmerged); round 14 migrated the REST
kind onto `request_bytes` (unmerged). Round 15 completes the canonical
migration for the remaining sync fetcher: cherry-picks round 14's
`http.py` foundation commits, then converts the marketplace providers,
service, studio adapter, router endpoints, and connector install path to
async. Overlaps are dedupe-on-rebase, noted in the PR body.

## The flaw

`marketplace._default_fetcher` (on `main`) is the last synchronous
`urllib` fetcher in the connectors package:

- Providers are synchronous (`OfficialRegistryProvider.search/get`,
  `DockerTrustIndex.load/lookup`, `MarketplaceService.search/featured/
  resolve`), called from sync FastAPI handlers — every registry fetch
  blocks a thread (and, in async contexts, would block the loop) for the
  network duration.
- No retry budget: a transient 503 fails the search instantly
  (reproduced: loopback 503-then-200 endpoint → 1 hit,
  `MarketplaceUnavailable`, where the canonical client retries to success).
- Unbounded reads on both paths (reproduced: 20 MB returned whole),
  followed by `json.loads` on the entire body.
- Redirects follow the stdlib opener's policy (ftp bounces attempted),
  not the scheme allowlist the initial-URL check intends (round 12's
  branch fixes this in place; this round supersedes that mechanism with
  the canonical client's no-follow default).

Refutation checked: "keep the sync seam and bridge with `asyncio.run` in
the default fetcher" — that preserves the blocking seam for every future
caller and breaks inside any running loop; the providers' only production
caller is the FastAPI sidecar, whose handlers can be `async def` directly.
The async conversion is bounded: two provider classes, one service, one
adapter, three router endpoints, one install path.

## Decision

1. **Foundation: cherry-pick round 14's canonical-client commits**
   (`request_bytes` streaming bounded reads + `MAX_RESPONSE_BYTES` in
   `http.py`, with their tests). Identical code on both branches;
   whichever PR lands second drops the duplicate commits on rebase.
2. **Async providers:** `Fetcher` becomes an async callable;
   `OfficialRegistryProvider._request/search/get`,
   `DockerTrustIndex.load/lookup`, `MarketplaceService._decorate/search/
   featured/resolve` become coroutines. `_default_fetcher` is async over
   `new_http_client().request_bytes(...)` with the existing initial-URL
   scheme check kept (fail before any client call) and its
   `(status, body)` shape preserved; `ValueError` from the bound becomes
   `MarketplaceUnavailable`. Redirects are not followed (canonical
   default), superseding round 12's handler approach on this branch.
3. **Async consumers:** `StudioMarketplace.search/featured/resolve/
   config_for` and `ConnectorService.add` become coroutines;
   `GET /marketplace/servers`, `GET /marketplace/featured`, and
   `POST /connectors` handlers become `async def` and await them.
   Test fakes (`FakeProvider`, `_FailingProvider`, `_NoTrust`) become
   async; route tests stay synchronous via `TestClient`.
4. **Reuse doc:** the stray-HTTP row loses its last entry (marketplace
   migrated); `docker` trust lookup remains best-effort (exceptions →
   no decoration) with the canonical client's retries now underneath.

Behaviour changes vs `main`, stated plainly: transient registry failures
retry within the canonical budget; oversized registry bodies are refused
(`MarketplaceUnavailable` → existing cache/preset degradation); redirects
are not followed (a redirecting registry endpoint now surfaces its 3xx
status through the providers' existing non-200 handling).

## Reuses

```text
Reuses: ConnectorHTTPClient.request_bytes + MAX_RESPONSE_BYTES (round 14, cherry-picked), the Fetcher injection seam (now async), MarketplaceUnavailable degradation paths (cache/presets) unchanged
Near-duplicates considered: none kept — the urllib fetcher is deleted, not wrapped; a sync-bridge asyncio.run wrapper was rejected (breaks inside a running loop, preserves the blocking seam)
New code and why: async conversions only; no new mechanisms
Provenance: n/a — nothing copied (cherry-picked commits are this audit series' own round 14)
```

## Non-goals

- `install.sh`/`install.ps1` signature verification (depends on round 7's
  unpushed signing workflow + minisign availability on user machines;
  separate round once signing lands).
- Changing provider pagination, cache TTL, listing normalization, or the
  verified semantics (round 6/13 are unmerged siblings; `_decorate` here
  keeps `main`'s behaviour apart from awaiting the lookup).
- Any Studio UI or schema change.

## Verification

Red-first: loopback reproduction inverted (503→200 succeeds, oversized
refused), provider/service tests converted to async fakes watched failing
against the sync seam, default-fetcher MockTransport tests, then
connectors + studio-api marketplace suites, `verify.py --changed`, and
`--default` with honest reporting.
