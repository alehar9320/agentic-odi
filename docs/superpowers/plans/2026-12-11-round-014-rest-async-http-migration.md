# Round 14 (REST async http.py migration) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** The REST connector's default fetch runs on the canonical async `ConnectorHTTPClient` (retries, pooling, bounded streaming reads, no redirect following) behind an async `Fetcher` seam; the synchronous `urllib` stray is deleted.

**Architecture:** Add `ConnectorHTTPClient.request_bytes()` in `http.py` — a streaming variant sharing `_request`'s retry policy (status checked before body read, chunks accumulated to `max_bytes + 1`, overflow raises `ValueError`) — plus `MAX_RESPONSE_BYTES` there. `rest/connector.py`: `Fetcher` becomes an async callable type, `_default_fetch` becomes async over `new_http_client()`, `_request` becomes async and its three callers await it.

**Tech Stack:** Python 3.10+, httpx (via canonical client), pytest-asyncio with injected async fakes and `httpx.MockTransport`.

**Spec:** `docs/superpowers/specs/2026-12-11-round-014-rest-async-http-migration-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–13 hunks. Overlaps PR #1453 (origin checks in `_next_url`/`_item_url`/`_request` — keep those methods' names/shapes so porting is awaits-only) and PR #1464 (`MAX_RESPONSE_BYTES` — one home in `http.py`, dedupe on rebase).
- Reuse ladder rung 1/2: use the canonical client that already exists; delete the stray copy. Provenance: n/a.
- TDD: async-seam tests first (existing suites converted become the red proof: sync fakes return tuples where awaitables are required).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

## Review Focus

- Transient 503 then 200 (default fetcher, real canonical client): ingest succeeds with records (today: instant failure, reproduced — 1 hit).
- Oversized body: refused with `ValueError` from the bounded read; ingest surfaces it as an error entry, preview returns `None`; memory never holds more than cap+1.
- Redirect (3xx + Location): not followed; status surfaced (preview `None`, following existing 3xx pin).
- Non-idempotent POST (webhook): retry only on pre-send transport failures / retryable statuses with replayable body — canonical policy, unchanged contract for callers.
- Injected async fakes: headers/body/timeout arguments identical to today's sync seam (existing assertions on calls stay green after `async def` conversion).
- Health caching behaviour unchanged (calls counted the same way).
- `_request` awaited everywhere: no sync-blocking fetch remains in async methods (grep: no `urlopen` left in `rest/connector.py`).

---

### Task 1: Bounded streaming request in the canonical client

**Files:**
- Modify: `packages/connectors/src/agentic_odi_connectors/http.py` (`MAX_RESPONSE_BYTES`, `ConnectorHTTPClient.request_bytes` sharing the retry loop)
- Test: `packages/connectors/tests/test_http_client.py` (or a new `test_http_request_bytes.py` if cleaner)

**Interfaces:**
- Consumes: existing `_request` retry policy (statuses, replayability, backoff/`Retry-After`, `sleep` injection).
- Produces: `async request_bytes(method, url, *, max_bytes=MAX_RESPONSE_BYTES, **kwargs) -> tuple[int, bytes]`; raises `ValueError` when the body exceeds `max_bytes`.

- [ ] **Step 1: Write the failing tests**

With `ConnectorHTTPClient(transport=httpx.MockTransport(handler), retries=N, sleep=noop)`:
happy path returns `(200, body)`; oversized body raises `ValueError`;
503-then-200 handler returns the 200 body (retry); redirect response
returned unfollowed (handler called once). Handler records requests.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/connectors/tests/test_http_client.py -q`
Expected: FAIL — `request_bytes`/`MAX_RESPONSE_BYTES` do not exist yet.

- [ ] **Step 3: Implement**

In `http.py`: add the constant; implement `request_bytes` by extracting
the retry loop so `_request` and `request_bytes` share policy (stream
each attempt, decide retry on status before reading the body, accumulate
with cap, same transport-error replayability rules). Keep `_request`'s
public behaviour byte-identical for existing suites.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/connectors/tests/test_http_client.py packages/connectors/tests/test_http_retries.py packages/connectors/tests/test_http_client_lifecycle.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/agentic_odi_connectors/http.py packages/connectors/tests/test_http_client.py
git commit -m "feat(connectors): bounded streaming requests on the canonical client"
```

### Task 2: REST connector goes async over the canonical client

**Files:**
- Modify: `packages/connectors/src/agentic_odi_connectors/rest/connector.py` (async `Fetcher` type, async `_default_fetch` via `new_http_client().request_bytes`, async `_request`, awaited callers in `preview`/`health`/`ingest`; drop `urllib` imports)
- Test: `packages/connectors/tests/test_rest_connector.py` (convert `_fetcher` + inline fakes to `async def`), `apps/cli/tests/test_connectors_cli.py` (its one inline fake → async)

**Interfaces:**
- Consumes: `new_http_client()` + `request_bytes` from Task 1; settings `method/headers/json_body/timeout` unchanged.
- Produces: `RestConnector`/`WebhookConnector` public async API unchanged; injected `Fetcher` is now
  `Callable[[str, str, dict[str, str], bytes | None, float], Awaitable[FetchResult]]`.

- [ ] **Step 1: Convert the test fakes first and watch them fail**

Convert `_fetcher` and inline sync fakes to `async def` (assertions on
calls unchanged). Add default-fetcher tests via monkeypatched
`new_http_client` factory returning
`ConnectorHTTPClient(transport=MockTransport(...), retries=0)`:
happy path `(200, body)`; oversized → `ValueError`; 302+Location returned
unfollowed.

Run: `uv run pytest packages/connectors/tests/test_rest_connector.py apps/cli/tests/test_connectors_cli.py -q`
Expected: FAIL — production still awaits nothing / calls sync seam wrongly
(async fakes return coroutines the sync `_request` treats as tuples).

- [ ] **Step 2: Implement the async seam**

`_default_fetch(method, url, headers, body, timeout)`: build client via
`new_http_client()`, `async with` it, call `request_bytes(method, url,
headers=headers, content=body, timeout=timeout)` (POST semantics via the
method argument; `content=None` for bodyless requests). `_request`
becomes `async def` returning `await self._fetch(...)`; `preview`,
`health`, `ingest` await it. Remove `urllib.request`/`urllib.parse`
imports that become unused (keep `urllib.parse` if `_item_url`/`_next_url`
still use it on `main` — they do).

- [ ] **Step 3: Run tests to verify they pass**

Run: `uv run pytest packages/connectors/tests/test_rest_connector.py apps/cli/tests/test_connectors_cli.py -q`
Expected: PASS (all pre-existing behaviour pins green on async fakes).

- [ ] **Step 4: Commit**

```bash
git add packages/connectors/src/agentic_odi_connectors/rest/connector.py packages/connectors/tests/test_rest_connector.py apps/cli/tests/test_connectors_cli.py
git commit -m "fix(connectors): REST fetcher runs on the canonical async client"
```

### Task 3: Docs, verify, PR

**Files:**
- Modify: `docs/architecture/reuse.md` canonical-owner row (REST stray removed; marketplace remains), `docs/connectors.md` only if it describes the sync fetcher (grep first).

- [ ] **Step 1: Doc touch** — reuse.md stray-copy row.

- [ ] **Step 2: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default` (clear
`.mypy_cache` first if spurious attr-defined errors appear; free
`/tmp/pytest-of-agent` on disk-full) and report actual outcomes.

- [ ] **Step 3: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-014`; check `body-truth`; update the draft PR from the plan commit; name the behaviour changes (retries now happen, redirects no longer followed, oversized refused) and the PR #1453/#1464 dedupe sequencing.
