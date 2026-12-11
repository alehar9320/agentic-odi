# Round 14 design: migrate the REST connector onto the canonical async HTTP client

**Status:** approved by the round directive (next queued flaw from the
Round 5 audit). Fresh branch from `origin/main`; PRs #1448–#1464 screened.
Sequencing vs PR #1453 (round 5, origin boundary) and #1464 (round 12,
`MAX_RESPONSE_BYTES` in `http.py`): whichever lands second rebases a small
mechanical conflict — this round's async seam keeps `_next_url` /
`_item_url` / `_request` names and shapes so round 5's origin checks port
as awaits-only changes, and the size constant has one home (`http.py`).

## Screening

Rounds 5/12 hardened the two stray synchronous fetchers (REST origin +
transport, marketplace scheme + size) but left both bypassing the
canonical client. Round 14 removes the REST stray entirely: the last
production caller-shaped sync fetcher goes away, and `new_http_client()`
gains its first production consumer.

## The flaw

`rest/connector.py` (on `main`):

- `_default_fetch` (`:90-99`) is a synchronous `urllib.request.urlopen` —
  the exact stray `docs/architecture/reuse.md` flags ("HTTP with retries |
  `agentic_odi_connectors/http.py` | `urllib.request.urlopen` in
  `rest/connector.py` and `marketplace.py`"). The canonical client exists,
  is tested (pool/timeout/retry lifecycle suites), and has **zero**
  production callers.
- `_request` is synchronous and called from async `ingest`/`health`/
  `preview`, so every fetch blocks the event loop for the network's
  duration (up to `settings.timeout`).
- No retry budget: a transient 503 fails the ingest immediately.
  Reproduced locally: endpoint answering 503 then 200 → 1 hit, 0 records,
  `HTTP Error 503` — while the canonical client's documented contract
  (retries=3 on 429/502/503/504 with backoff, replay-safety for
  non-idempotent bodies) exists precisely for this.

Refutation checked: "the sync seam is the test injection point" — the
seam stays, only its calling convention becomes async; every fake in the
suites is a few lines and mechanical to convert. "Canonical client lacks
bounded reads" — true today (its `_request` returns whole-body responses),
which is why this round extends it with a bounded streaming variant
rather than reading whole bodies and checking length after the fact.

## Decision

1. **Canonical bounded request.** Add
   `ConnectorHTTPClient.request_bytes(method, url, *, max_bytes=MAX_RESPONSE_BYTES, **kwargs) -> tuple[int, bytes]`
   in `http.py`, sharing `_request`'s retry policy by refactoring the
   retry loop over a streaming send: each attempt streams via
   `client.stream(...)`, checks retryable status *before* consuming the
   body, then accumulates chunks and raises `ValueError` the moment the
   bound is exceeded (memory bounded during transfer, not after).
   `MAX_RESPONSE_BYTES = 10_000_000` lives in `http.py` (same value PRs
   #1453/#1464 carry; dedupe on rebase). Existing `_request`/`get`/`post`
   behaviour and signatures are unchanged for their test consumers.
2. **REST fetcher becomes async** over the canonical client:
   `Fetcher = Callable[..., Awaitable[FetchResult]]`;
   `_default_fetch` is `async`, builds `new_http_client()` per call
   (factory-per-operation, closed via `async with` — the documented
   ownership pattern), passes the connector's per-request `timeout`
   through, and returns `request_bytes(...)`. Redirects are not followed
   (httpx default in the canonical client): 3xx surfaces as the status,
   which `preview` already maps to `None` and `ingest`/`health` handle
   as today with fake fetchers.
3. **`_request` becomes async**; `preview`/`health`/`ingest` await it.
   Public connector API (`preview/health/ingest` coroutines, settings
   model, factory construction) is unchanged; only injected fetchers must
   be coroutines now (both test suites updated mechanically).
4. **Reuse doc:** the stray-copy row in `reuse.md` loses the REST half
   (marketplace's fetcher remains, hardened in round 12).

Behaviour changes vs today, stated plainly: transient statuses and
pre-send transport failures retry within the canonical budget; oversized
bodies raise `ValueError` (ingest records it as an error entry, preview
returns `None`, health reports not-ok — the same fail-closed surfaces the
sync code had for fetch exceptions); redirects are no longer followed.

## Reuses

```text
Reuses: ConnectorHTTPClient/new_http_client retry+pool+timeout machinery (http.py), the Fetcher injection seam (now async), factory construction in factory.py (unchanged call sites)
Near-duplicates considered: none kept — the urllib default is deleted, not wrapped
New code and why: request_bytes streaming variant in http.py (shared retry loop, bounded accumulation); async _default_fetch/_request in rest/connector.py
Provenance: n/a — nothing copied
```

## Non-goals

- Porting round 5's origin-boundary checks (PR #1453 owns them; this
  round keeps `_next_url`/`_item_url` shapes so they port as awaits).
- Migrating the marketplace fetcher (round 12 hardened it in place; its
  async migration can follow the same `request_bytes` seam later).
- Changing retry defaults, pool sizing, or env configuration semantics.
- Sync-fetcher backward compatibility: injected fetchers must become
  coroutines (two test suites updated in this PR; no production callers
  inject fetchers).

## Verification

Red-first tests (async fake fetchers everywhere they exist today;
`_default_fetch` against an httpx MockTransport: happy path, oversized
refusal, redirect not followed, transient-retry success; `request_bytes`
bounded-stream unit tests in the http suites), then connectors + CLI
connector suites, `verify.py --changed`, and `--default` with honest
reporting.
