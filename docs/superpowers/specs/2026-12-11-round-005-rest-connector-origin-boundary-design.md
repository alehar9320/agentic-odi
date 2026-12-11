# Round 5 design: the REST connector must not follow server/LLM-supplied URLs off its configured origin

**Status:** approved by the round directive (next queued flaw from the
Round 1 audit). Fresh branch from `origin/main`; PRs #1448–#1451 screened.

## Screening

Rounds 1–3 touched `packages/core`; round 4 touched MCP server, studio-api
chat, and CLI clients. Round 5 touches `packages/connectors` REST kind and
its tests, plus one doc paragraph — none of rounds 1–4's files.

## The flaw (source → boundary → sink)

Intent, `docs/architecture/trust-boundaries.md:133-134`: connector egress
is bounded to "the endpoints the config names"; `:35-38`: connector tokens
are env-expanded placeholders whose values are never stored — and never
meant to leave for an arbitrary origin. `docs/architecture/reuse.md:42`
names the canonical HTTP owner (`connectors/http.py`); `rest/connector.py`'s
`urllib.request.urlopen` is a flagged stray copy.

Implemented reality (`packages/connectors/.../rest/connector.py`):

- `_next_url` (`:143-154`) returns an absolute `http(s)://` URL from the
  response payload verbatim; `ingest` (`:271-297`) follows it (up to 100
  pages, deduped only), and `_request` (`:129-141`) attaches the configured
  headers (e.g. `Authorization`) and JSON body to *any* URL. A
  protocol-relative `//evil/…` cursor is resolved by `urljoin` onto the
  attacker host just as surely.
- `_item_url` (`:233-244`) returns `external_id` verbatim when it starts
  with `http://`/`https://`. Reachable remotely: MCP `links_add` →
  `_resolve_link_preview` (`mcp_server.py:2259-2289`) builds the connector
  and calls `preview(external_id)` — i.e. an LLM/agent tool argument becomes
  a credentialed GET before any consent step.
- `_default_fetch` (`:90-99`): no scheme/host validation (any scheme
  `urlopen` supports), the stdlib opener follows redirects and copies
  headers cross-origin (including https→http downgrade), and
  `response.read()` is unbounded — a hostile endpoint can exhaust memory.

Reproduced on `origin/main` with a recording fake fetcher: a page whose
`next` is `https://attacker.example/collect` is fetched **with**
`Authorization: Bearer SECRET`; `preview("https://169.254.169.254/latest/meta-data/")`
is fetched with the same header and its `title` returned for persistence.

Refutation checked: absolute pagination URLs and full-URL preview are
common API shapes, and same-origin full-URL preview is pinned by
`test_preview_accepts_a_full_url_as_the_external_id`. But nothing scopes
either to the configured origin, and credentials must never cross origins.
Token-gated sidecar/MCP routes bound the SSRF read side; the credential
disclosure to an attacker-chosen origin remains.

## Decision

Enforce the configured origin at the connector boundary, and make the
default transport fail closed:

1. **Origin helper.** `_origin(url)` = `(scheme, hostname, effective port)`
   for http/https URLs with a hostname and no userinfo (userinfo is
   rejected: auth belongs in configured headers, and userinfo is a classic
   host-spoofing/confusion vector); `_same_origin(candidate, base)`.
   Effective port handles `:443`-explicit vs implicit equivalence.
2. **Pagination.** `_next_url` resolves relative cursors against the
   configured URL as today, then returns the candidate only when it is
   same-origin; otherwise `None` — paging stops, records already ingested
   are kept, no request is made.
3. **Preview.** `_item_url` returns `None` for an absolute external id that
   is not same-origin; `preview` then returns `None` without fetching.
   Same-origin full URLs keep working (existing pin).
4. **Header gating (defense in depth).** `_request` attaches configured
   headers only when the target is same-origin with `settings.url`.
5. **Default transport.** `_default_fetch`: http/https scheme allowlist
   (mirroring `marketplace.py:96-100`), a redirect handler that refuses
   cross-origin redirects (stdlib raises `HTTPError` → existing caller
   handling: preview `None`, ingest error, health not-ok), and a bounded
   read (`MAX_RESPONSE_BYTES`, 10 MB per response) that raises on overflow.

The synchronous `Fetcher` seam is preserved (tests inject fakes; webhook
kind inherits the protections). Migrating the REST kind onto the async
`http.py` client is the reuse-ladder end state but changes the fetcher
contract for every caller/test — recorded below as a follow-up, not
smuggled into this security fix. `marketplace.py`'s own redirect/read
behaviour sends no credentials and already allowlists schemes; it is a
separate candidate.

## Reuses

```text
Reuses: scheme allowlist pattern (marketplace.py _default_fetcher), Fetcher injection seam and MAX_PAGES bound (rest/connector.py), urljoin relative-cursor behaviour (existing test pins)
Near-duplicates considered: agentic_odi_connectors.http.new_http_client — async httpx client; adopting it means reworking the synchronous Fetcher contract (all RestConnector callers/tests), deferred as a follow-up round candidate in favour of closing the credential leak atomically now
New code and why: _origin/_same_origin helpers and a redirect handler inside rest/connector.py — the boundary logic no existing helper provides (http.py has no origin concept)
Provenance: n/a — nothing copied
```

## Non-goals

- Migrating `RestConnector` onto `new_http_client()` (async contract change).
- Hardening `marketplace.py` redirects/response size (no credentials sent;
  schemes already allowlisted) — later candidate.
- DNS-rebinding/TOCTOU pinning, private-IP egress policy: the configured
  origin is operator-chosen (loopback/private endpoints are legitimate
  connector targets); the boundary enforced here is *configured vs
  server/LLM-supplied*, per trust-boundaries.md.
- Changing `_preview_url` (display link from payload): never fetched.

## Verification

Red-first tests in `packages/connectors/tests/test_rest_connector.py`
(cross-origin + protocol-relative `next` never fetched and never receive
headers; cross-origin/userinfo-spoof preview never fetched; same-origin
paths still work; default-fetch scheme refusal, cross-origin redirect
refusal, oversized-response refusal), then connectors suite,
`verify.py --changed`, and `--default` before ready-for-review.
