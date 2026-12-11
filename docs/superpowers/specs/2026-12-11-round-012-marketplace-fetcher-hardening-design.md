# Round 12 design: the marketplace fetcher must bound redirects and response size

**Status:** approved by the round directive (next queued flaw from the
Round 1 audit). Fresh branch from `origin/main`; PRs #1448–#1463 screened.

## Screening

Round 5 hardened the REST connector's fetcher (origin boundary, redirect
handler, 10 MB cap in `rest/connector.py`); round 6 fixed marketplace
identity. Round 12 hardens the marketplace's own `_default_fetcher` — the
sibling stray `urlopen` round 5 explicitly deferred — and moves the size
cap to the canonical `http.py` home both fetchers share.

## The flaw

`marketplace._default_fetcher` (`marketplace.py:96-108`) checks the
*initial* URL scheme, then uses the global `urlopen` opener:

- **Redirects are unbounded in scheme.** The stdlib opener's redirect
  handler permits `ftp` targets. Reproduced locally: a 302 to
  `ftp://127.0.0.1:1/x` is actually followed (connection attempted). A
  hostile or compromised listing endpoint (the registries are third-party
  unauthenticated HTTP sources, `marketplace.py:4-11`) can bounce the
  fetcher to non-HTTP schemes or downgrade https→http, beyond the policy
  the initial-URL check intends. (`file://` happens to be refused by the
  stdlib handler today — returned as a synthetic 302 — but that is
  incidental stdlib behaviour, not this code's policy.)
- **Responses are unbounded in size.** `response.read()` (and
  `exc.read()` on the HTTPError path) reads the entire body into memory.
  Reproduced: a 20 MB body is returned whole. Registry/Docker JSON is
  small (paginated, `MAX_LIMIT=100`); an oversized body is never legitimate.

No credentials are sent by this fetcher (only `Accept: application/json`),
so — unlike round 5 — the flaws are protocol-smuggling and memory-exhaustion,
not credential disclosure. Both are fail-open today: the caller cannot
distinguish a refused redirect from data.

Refutation checked: "the initial scheme check plus stdlib covers it" —
the ftp redirect disproves the redirect half empirically, and nothing
bounds the read on either path.

## Decision

Mirror round 5's transport hardening, adapted to this fetcher's policy
(no credentials, fixed known registry hosts, no configured origin):

1. **Shared bound.** `MAX_RESPONSE_BYTES = 10_000_000` moves to its
   canonical home `agentic_odi_connectors.http` (the reuse.md owner for
   connector HTTP). Marketplace imports it from there. (PR #1453's REST
   connector defines the same value locally; whichever lands second
   deduplicates to the http.py constant — noted in the PR body.)
2. **Scheme-safe redirects.** `_default_fetcher` builds its opener with a
   handler whose `redirect_request` allows only `http`/`https` targets
   (the same allowlist as the initial URL). A refused redirect surfaces
   as `HTTPError` → the existing `(code, body)` return for HTTP errors,
   or `MarketplaceUnavailable` — never a followed non-HTTP scheme.
3. **Bounded reads on both paths.** Success and `HTTPError` bodies are
   read via one `_read_bounded` helper (`read(MAX+1)`, raise
   `MarketplaceUnavailable` on overflow) — oversized error bodies cannot
   bypass the cap through the exception path.
4. Initial-URL scheme check, timeout, headers, and return shape
   (`FetchResult = tuple[int, bytes]`) unchanged; injected fetchers in
   providers/tests untouched.

## Reuses

```text
Reuses: canonical HTTP home agentic_odi_connectors.http (reuse.md owner row), round-5 redirect-handler + bounded-read pattern adapted to scheme-only policy, MarketplaceUnavailable error surface providers already handle
Near-duplicates considered: rest/connector.py's _SameOriginRedirectHandler — deliberately not shared: that policy is same-origin because it sends credentials; this fetcher sends none and has no configured origin, so scheme-only is its correct policy. The size cap constant is shared via http.py instead of a second literal.
New code and why: _SafeRedirectHandler + _read_bounded in marketplace.py; MAX_RESPONSE_BYTES in http.py
Provenance: n/a — nothing copied
```

## Non-goals

- Migrating marketplace fetching onto the async `new_http_client()` (the
  `Fetcher` seam is synchronous and injected everywhere; same deferred
  migration as round 5).
- Same-origin redirect restriction (no credentials and no configured
  origin here; scheme restriction is the proportionate policy).
- Changing provider pagination, caching, or listing normalization.

## Verification

Red-first tests in `test_marketplace.py` (redirect handler refuses
`ftp`/`file` targets and allows http/https; oversized success and error
bodies refused with `MarketplaceUnavailable`; happy-path fake opener
returns `(status, body)` unchanged), locally reproduced against a real
loopback server before the fix, then connectors suite,
`verify.py --changed`, and `--default` with honest reporting.
