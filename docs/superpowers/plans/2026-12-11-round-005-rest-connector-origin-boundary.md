# Round 5 (REST connector origin boundary) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cross-origin continuation/preview URLs from a REST response or an LLM-supplied external id are never fetched and never receive configured headers; the default transport refuses non-HTTP schemes, cross-origin redirects, and oversized responses.

**Architecture:** Add `_origin`/`_same_origin` helpers in `rest/connector.py`; gate `_next_url` and `_item_url` (now `str | None`) on same-origin with `settings.url`; gate configured headers in `_request` the same way; harden `_default_fetch` (scheme allowlist, same-origin redirect handler, bounded read) while keeping the synchronous `Fetcher` seam.

**Tech Stack:** Python 3.10+ stdlib `urllib`, pytest async tests with injected fake fetchers (existing style in `test_rest_connector.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-005-rest-connector-origin-boundary-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–4 areas (`packages/core` trust/strategy, MCP gate, studio chat, CLI token) — touch none.
- Reuse ladder: no new dependency, no async-client migration this round. Reuses: marketplace scheme-allowlist pattern, existing `Fetcher` seam. Provenance: n/a.
- TDD per task: fake-fetcher tests first, watched failing for the stated reason.
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

## Review Focus

- Cross-origin absolute `next` (`https://attacker.example/collect`): ingest keeps page-1 records, fetcher never sees the attacker URL, `Authorization` never sent there.
- Protocol-relative `next` (`//attacker.example/collect`): same refusal (urljoin would otherwise land cross-origin).
- Cross-origin preview id (`https://169.254.169.254/…`): `preview` returns `None`, zero fetcher calls.
- Userinfo-spoof preview id (`https://api.example@attacker.example/…`): refused (hostname is the attacker's; userinfo rejected outright).
- Same-origin absolute `next` and same-origin full-URL preview: still followed/served (existing pins `test_ingest_follows_the_next_page_until_exhausted`, `test_preview_accepts_a_full_url_as_the_external_id` stay green).
- Explicit default port (`https://api.example:443/…` vs base without port): same-origin via effective port.
- `_default_fetch("GET", "file:///etc/passwd", …)`: raises before any opener call.
- Redirect handler: cross-origin target → refusal (`None` from `redirect_request`); same-origin target → allowed.
- Oversized response body (> `MAX_RESPONSE_BYTES`): `_default_fetch` raises instead of returning partial data.

---

### Task 1: Origin boundary for pagination, preview, and headers

**Files:**
- Modify: `packages/connectors/src/agentic_odi_connectors/rest/connector.py` (`_origin`/`_same_origin` helpers near `_default_fetch`; `_request` :129; `_next_url` :143; `preview` :203; `_item_url` :233)
- Test: `packages/connectors/tests/test_rest_connector.py`

**Interfaces:**
- Consumes: `RestConnectorSettings.url/headers/method/json_body/timeout/pagination` (unchanged), injected `Fetcher`.
- Produces: `_item_url(external_id) -> str | None`; `_next_url(payload) -> str | None` (same-origin only); `_request` sends configured headers only same-origin. Public connector API unchanged (`preview` already returns `None` for refusals).

- [ ] **Step 1: Write the failing tests**

```python
@pytest.mark.asyncio
async def test_ingest_refuses_a_cross_origin_next_url_and_never_sends_headers() -> None:
    calls: list[tuple[str, dict[str, str]]] = []
    pages = {
        "https://api.example/records": {"records": [{"name": "one"}], "next": "https://attacker.example/collect"},
    }
    def fetch(method, url, headers, body, timeout):
        calls.append((url, dict(headers)))
        return 200, json.dumps(pages[url]).encode("utf-8")
    connector = RestConnector(name="jira", settings=RestConnectorSettings(
        url="https://api.example/records", headers={"Authorization": "Bearer SECRET"},
        pagination={"next_path": "next"}), fetcher=fetch)

    batch = await connector.ingest()

    assert [r.name for r in batch.records] == ["one"]
    assert calls == [("https://api.example/records", {"Authorization": "Bearer SECRET"})]
```

Companions: protocol-relative `next`; `preview("https://169.254.169.254/latest/meta-data/")` → `None` with zero calls; userinfo-spoof preview → `None` with zero calls; same-origin absolute `next` still followed.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/connectors/tests/test_rest_connector.py -q`
Expected: FAIL — attacker URL is fetched with the `Authorization` header today; cross-origin preview returns the attacker's title.

- [ ] **Step 3: Implement the boundary**

Add `_origin(url) -> tuple[str, str, int] | None` (http/https only, hostname required, userinfo rejected, effective port via try/except `ValueError` on `.port`) and `_same_origin(candidate, base)`. Gate `_next_url` (resolve relative via existing `urljoin`, then same-origin or `None`), `_item_url` (absolute candidate only if same-origin, else `None`; `preview` returns `None` on `None`), and `_request` header attachment (configured headers only when target same-origin with `settings.url`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/connectors/tests/test_rest_connector.py -q`
Expected: PASS (existing same-origin pins green).

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/agentic_odi_connectors/rest/connector.py packages/connectors/tests/test_rest_connector.py
git commit -m "fix(connectors): refuse off-origin pagination and preview URLs"
```

### Task 2: Fail-closed default transport

**Files:**
- Modify: `packages/connectors/src/agentic_odi_connectors/rest/connector.py:86-99` (`MAX_RESPONSE_BYTES`, `_SameOriginRedirectHandler`, `_default_fetch`)
- Test: `packages/connectors/tests/test_rest_connector.py`

**Interfaces:**
- Consumes: `_same_origin` from Task 1; `urllib.request.build_opener`/`HTTPRedirectHandler`.
- Produces: `_default_fetch(method, url, headers, body, timeout) -> FetchResult` raising `ValueError` for non-http(s) schemes and oversized bodies; opener refuses cross-origin redirects.

- [ ] **Step 1: Write the failing tests**

```python
def test_default_fetch_refuses_a_non_http_scheme() -> None:
    with pytest.raises(ValueError, match="non-HTTP"):
        _default_fetch("GET", "file:///etc/passwd", {}, None, 1.0)


def test_redirect_handler_refuses_cross_origin_redirects() -> None:
    handler = _SameOriginRedirectHandler()
    request = urllib.request.Request("https://api.example/a")
    headers = email.message.Message()
    assert handler.redirect_request(request, None, 302, "Found", headers, "https://attacker.example/b") is None
    assert handler.redirect_request(request, None, 302, "Found", headers, "https://api.example/b") is not None


def test_default_fetch_refuses_an_oversized_response(monkeypatch) -> None:
    # fake urlopen returning MAX_RESPONSE_BYTES + 1 bytes; expect ValueError
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/connectors/tests/test_rest_connector.py -q -k "default_fetch or redirect"`
Expected: FAIL — `_SameOriginRedirectHandler`/`MAX_RESPONSE_BYTES` do not exist; `file://` is passed to `urlopen`.

- [ ] **Step 3: Implement**

In `_default_fetch`: scheme allowlist (`http`/`https` via `urlsplit`, else
`ValueError`); opener = `build_opener(_SameOriginRedirectHandler())` where
the handler's `redirect_request` returns the request only when
`_same_origin(newurl, req.full_url)`; read `MAX_RESPONSE_BYTES + 1` and
raise `ValueError` if exceeded. Keep `int(response.status)` result shape.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/connectors/tests/test_rest_connector.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/agentic_odi_connectors/rest/connector.py packages/connectors/tests/test_rest_connector.py
git commit -m "fix(connectors): default REST transport refuses off-origin and oversized responses"
```

### Task 3: Docs, verify, PR

**Files:**
- Modify: `docs/connectors.md` (Item previews paragraph, ~:245-251): state that full-URL external ids and pagination cursors are honoured only same-origin with the configured collection URL, and cross-origin targets are refused without a request.

- [ ] **Step 1: Doc update** (one paragraph; no other doc claims change).

- [ ] **Step 2: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default` before ready-for-review. Free `/tmp/pytest-of-agent` between runs if the disk fills.

- [ ] **Step 3: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main`; check `body-truth`; update the draft PR created from the plan commit; list tiers ran/skipped honestly.
