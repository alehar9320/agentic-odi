# Round 12 (marketplace fetcher hardening) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** The marketplace default fetcher refuses non-HTTP(S) redirect targets and oversized responses on both the success and HTTP-error paths, using one shared `MAX_RESPONSE_BYTES` from `agentic_odi_connectors.http`.

**Architecture:** Add `MAX_RESPONSE_BYTES` to `http.py`; in `marketplace.py` add `_SafeRedirectHandler` (scheme allowlist, mirroring the initial-URL check) and `_read_bounded()`; `_default_fetcher` builds an opener with the handler and reads both success and `HTTPError` bodies through the bound, raising `MarketplaceUnavailable` on overflow.

**Tech Stack:** Python 3.10+ stdlib `urllib`, pytest with fake openers/handlers (no network).

**Spec:** `docs/superpowers/specs/2026-12-11-round-012-marketplace-fetcher-hardening-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–11 areas (round 5's `rest/connector.py` and round 6's `_decorate` stay untouched; the shared constant may make round 5's local copy dedupable on rebase — noted in PR body).
- Reuse ladder: canonical home is `http.py` (reuse.md); no new dependency. Provenance: n/a.
- TDD: handler/cap tests watched failing before implementation.
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

## Review Focus

- 302 → `ftp://…`: refused (handler returns `None`), never attempted.
- 302 → `file:///etc/passwd`: refused by policy (not by stdlib accident).
- 302 → `https://…` / `http://…`: allowed (legitimate registry redirects keep working).
- 200 with body > `MAX_RESPONSE_BYTES`: `MarketplaceUnavailable`, no partial body returned.
- HTTPError (e.g. 500) with oversized body: `MarketplaceUnavailable`, not `(500, huge_body)`.
- Happy path unchanged: small 200 body returns `(200, body)`; small error body returns `(code, body)` as today.
- Initial non-HTTP URL: still refused before any opener call (existing pin).

---

### Task 1: Shared bound + safe redirect handler + bounded reads

**Files:**
- Modify: `packages/connectors/src/agentic_odi_connectors/http.py` (add `MAX_RESPONSE_BYTES` near the other constants)
- Modify: `packages/connectors/src/agentic_odi_connectors/marketplace.py` (`_SafeRedirectHandler`, `_read_bounded`, `_default_fetcher` opener)
- Test: `packages/connectors/tests/test_marketplace.py`

**Interfaces:**
- Consumes: nothing new (stdlib `urllib.request`).
- Produces: `agentic_odi_connectors.http.MAX_RESPONSE_BYTES: int`; `_default_fetcher(url, timeout) -> FetchResult` unchanged signature/return shape.

- [ ] **Step 1: Write the failing tests**

```python
def test_redirect_handler_refuses_non_http_targets() -> None:
    import email.message, urllib.request
    from agentic_odi_connectors.marketplace import _SafeRedirectHandler
    handler = _SafeRedirectHandler()
    request = urllib.request.Request("https://registry.example/v0/servers")
    headers = email.message.Message()
    for target in ("ftp://127.0.0.1/x", "file:///etc/passwd"):
        assert handler.redirect_request(request, None, 302, "Found", headers, target) is None
    for target in ("https://registry.example/other", "http://registry.example/other"):
        assert handler.redirect_request(request, None, 302, "Found", headers, target) is not None


def test_default_fetcher_refuses_an_oversized_response(monkeypatch) -> None:
    # fake opener (patch urllib.request.build_opener in marketplace namespace)
    # returns a response whose read() yields MAX_RESPONSE_BYTES + 1 bytes
    with pytest.raises(MarketplaceUnavailable, match="exceeds"):
        _default_fetcher("https://registry.example/v0/servers", timeout=1.0)


def test_default_fetcher_refuses_an_oversized_error_body(monkeypatch) -> None:
    # fake opener raising HTTPError(500) with oversized BytesIO body
    with pytest.raises(MarketplaceUnavailable, match="exceeds"):
        _default_fetcher("https://registry.example/v0/servers", timeout=1.0)
```

Plus a happy-path pin: fake opener returning `(200, b"{}")`-shaped response
asserts `_default_fetcher` returns `(200, b"{}")` (passes before and after).

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/connectors/tests/test_marketplace.py -q`
Expected: FAIL — `_SafeRedirectHandler`/`MAX_RESPONSE_BYTES` do not exist; oversized bodies return whole today (reproduced live: 20 MB read, ftp redirect attempted).

- [ ] **Step 3: Implement**

`http.py`: add `MAX_RESPONSE_BYTES = 10_000_000` with the bounded-memory
comment. `marketplace.py`: import it; `_SafeRedirectHandler.redirect_request`
returns `None` unless `urlsplit(newurl).scheme.lower() in ("http", "https")`,
else delegates to `super()`; `_read_bounded(stream, url)` reads
`MAX_RESPONSE_BYTES + 1` and raises `MarketplaceUnavailable(...exceeds...)`;
`_default_fetcher` keeps the initial scheme check, builds
`build_opener(_SafeRedirectHandler())`, reads success via `_read_bounded`,
and on `HTTPError` returns `(exc.code, _read_bounded(exc, url))` (overflow
propagates as `MarketplaceUnavailable`).

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/connectors/tests/test_marketplace.py -q`
Expected: PASS (existing 19 + new tests).

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/agentic_odi_connectors/http.py packages/connectors/src/agentic_odi_connectors/marketplace.py packages/connectors/tests/test_marketplace.py
git commit -m "fix(connectors): marketplace fetcher refuses off-scheme redirects and oversized bodies"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned. `docs/connectors.md` makes no fetcher-transport claims beyond the client factory section (round 5 territory); no README hand-edit.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default` and report
the actual outcome (clear `.mypy_cache` first if spurious attr-defined
errors appear; free `/tmp/pytest-of-agent` between runs on disk-full).

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main --head-ref origin/opencode/2026-12-11-round-012`; check `body-truth`; update the draft PR from the plan commit; note the round‑5 constant dedup sequencing.
