# Round 15 (marketplace async migration) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Every marketplace fetch runs on the canonical async client behind an async `Fetcher` seam; the synchronous `urllib` fetcher and sync provider/service/adapter/router chain are deleted.

**Architecture:** Cherry-pick round 14's `http.py` foundation (`request_bytes` + `MAX_RESPONSE_BYTES` + tests), then convert `OfficialRegistryProvider`/`DockerTrustIndex`/`MarketplaceService` to coroutines over an async `Fetcher`, propagate awaits through `StudioMarketplace` and `ConnectorService.add`, and make the three router handlers `async def`.

**Tech Stack:** Python 3.10+, httpx via canonical client, FastAPI, pytest-asyncio (strict), `httpx.MockTransport` for default-fetcher tests.

**Spec:** `docs/superpowers/specs/2026-12-11-round-015-marketplace-async-migration-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–14 hunks. Expected overlaps: PR #1464 (marketplace fetcher hardening in place — superseded here by canonical-client adoption; dedupe on rebase), PR #1466 (round 14 foundation cherry-picked; drop duplicates on rebase).
- Reuse ladder: canonical client only; delete the stray. Provenance: n/a (cherry-picks are this series' own round 14).
- TDD: convert fakes/tests to async first, watch them fail against the sync seam, then migrate production.
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Transient 503→200 registry endpoint (real canonical client): search succeeds (today: instant `MarketplaceUnavailable`).
- Oversized registry body: `MarketplaceUnavailable` from the bound; service degrades to cache/presets as today.
- Redirecting registry endpoint: not followed; 3xx surfaces through existing non-200 handling.
- Non-HTTP initial URL: still refused before any client call (existing pin, now awaited).
- Trust lookup failure: still degrades to unverified (existing pin).
- Install flow: marketplace-id install still resolves + persists through the async chain (route tests green).
- No `urlopen` remains in `marketplace.py`; no sync `Fetcher` callables remain in tests.

---

### Task 1: Cherry-pick the canonical foundation from round 14

**Files:**
- Cherry-pick: `c56fdceba` (feat: bounded streaming requests) + `7df3da331` (style) from `opencode/2026-12-11-round-014` — touches only `http.py` + `test_http_client.py`.

- [ ] **Step 1: Cherry-pick and verify**

Run: `git cherry-pick c56fdceba 7df3da331`
Run: `uv run pytest packages/connectors/tests/test_http_client.py packages/connectors/tests/test_http_retries.py -q`
Expected: PASS. (If cherry-pick conflicts, the overlapping hunks vs `main` should be none — round 14 branched from the same `main`.)

### Task 2: Convert marketplace tests to async fakes (RED)

**Files:**
- Modify: `packages/connectors/tests/test_marketplace.py` (`_fetcher` → async; lambda fetchers → named async helpers; service/provider/trust calls awaited; tests using them become `async def` with `@pytest.mark.asyncio`)
- Modify: `apps/studio-api/tests/test_studio_marketplace.py` (`FakeProvider`, `_FailingProvider`, `_NoTrust` → async methods; route tests unchanged)

- [ ] **Step 1: Convert the fakes**

`_fetcher` inner `fetch` → `async def`; the three `(500, b"{}")` lambdas →
one module-level `async def _unavailable(url, timeout): return 500, b"{}"`;
`(_ for _ in ()).throw(OSError())` lambda →
`async def _offline(url, timeout): raise OSError(...)`.
Service-level tests: `service.search(...)` → `await service.search(...)`,
`service.featured(...)` / `resolve(...)` likewise, tests become async.
Add default-fetcher tests via monkeypatched `new_http_client` factory
(MockTransport): happy path returns `(200, body)`; oversized raises
`MarketplaceUnavailable`; 302 returned unfollowed (handler called once);
keep the existing non-HTTP refusal test (now awaited).

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/connectors/tests/test_marketplace.py apps/studio-api/tests/test_studio_marketplace.py -q`
Expected: FAIL — sync production calls the async fakes and gets coroutines
where tuples are expected (and vice versa at the seams).

### Task 3: Migrate providers, service, adapter, router, install path

**Files:**
- Modify: `packages/connectors/src/agentic_odi_connectors/marketplace.py`
  - `Fetcher` type → `Callable[[str, float], Awaitable[FetchResult]]`
  - `_default_fetcher` async: scheme check first, then
    `async with new_http_client() as client: return await client.request_bytes("GET", url, headers={"Accept": "application/json"}, timeout=timeout)`
    with `ValueError` → `MarketplaceUnavailable`; drop `urllib` imports
  - `MarketplaceProvider` protocol: async `search`/`get`
  - `OfficialRegistryProvider._request/search/get` async (cache writes unchanged)
  - `DockerTrustIndex.load/lookup` async (lookup still swallows fetch exceptions → `None`)
  - `MarketplaceService._decorate/search/featured/resolve` async (`_filter` stays sync)
- Modify: `apps/studio-api/src/agentic_odi_studio_api/studio/marketplace.py` (async `search`/`featured`/`resolve`/`config_for`)
- Modify: `apps/studio-api/src/agentic_odi_studio_api/studio/connectors.py` (`add` async: marketplace branch awaits `config_for`)
- Modify: `apps/studio-api/src/agentic_odi_studio_api/studio/router.py` (`search_marketplace`, `featured_marketplace`, `add_connector` → `async def` with awaits)

- [ ] **Step 1: Implement the migration** (order: marketplace.py → adapter → connectors.add → router; grep after each step for remaining sync callers: `grep -rn "\.search(\|\.featured(\|\.resolve(\|config_for(" apps/studio-api/src apps/cli/src packages/connectors/src`)

- [ ] **Step 2: Run tests to verify they pass**

Run: `uv run pytest packages/connectors/tests/test_marketplace.py apps/studio-api/tests/test_studio_marketplace.py apps/studio-api/tests/test_studio_connectors.py -q` (adjust last filename to the actual connectors suite if present)
Expected: PASS.

- [ ] **Step 3: Lint/format, commit**

```bash
uv run ruff format <touched files> && uv run ruff check <touched files>
git add -A && git commit -m "fix(connectors): marketplace fetches run on the canonical async client"
```

### Task 4: Docs, verify, PR

**Files:**
- Modify: `docs/architecture/reuse.md` stray-HTTP row (marketplace half removed — no stray sync fetchers remain in connectors).

- [ ] **Step 1: Doc touch** — reuse.md row.

- [ ] **Step 2: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default` (clear
`.mypy_cache` first if spurious attr errors appear; free tmp on disk-full)
and report actual outcomes.

- [ ] **Step 3: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-015`; check `body-truth`; update the draft PR from the plan commit; name the behaviour changes (retries now happen, redirects unfollowed, oversized refused) and the #1464/#1466 dedupe sequencing.
