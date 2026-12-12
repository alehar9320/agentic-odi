# Round 59 (REST preview origin pin) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:running-strong (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `RestConnector._item_url` uses absolute external ids verbatim only when same-origin with `settings.url` (else percent-encodes them as id segments under the configured base); `_next_url` follows only same-origin cursors; `_default_fetch` bounds response reads.

**Architecture:** Module-level `_origin(url)` / `_same_origin(url, base)` helpers in `rest/connector.py` (scheme+host+effective port); apply in `_item_url` and `_next_url`; `_default_fetch` reads `MAX_RESPONSE_BYTES + 1` and raises `ValueError` on overflow (bound imported from connectors http client).

**Tech Stack:** Python 3.10+, pytest (`packages/connectors/tests/test_rest_connector.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-059-rest-preview-origin-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–58 hunks (verified: rounds 5/14 touched this file's transport/redirect/bounds, not initial-URL origin construction).
- Reuse ladder: `urllib.parse` decomposition already in-file; `MAX_RESPONSE_BYTES` from `connectors/http.py`. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (captured fetcher shows credentials posted to attacker URL).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs. Repros use injected fetchers only — never real network.

## Review Focus

- Cross-origin absolute `external_id`: captured fetch URL stays under settings origin (percent-encoded id segment); Authorization never leaves the configured host.
- Same-host absolute `external_id`: verbatim (existing pin green).
- `_next_url`: same-origin absolute kept; cross-origin absolute and protocol-relative → `None` (pagination ends); relative cursor unchanged.
- `_default_fetch`: oversize response raises `ValueError`; normal responses unchanged.

---

### Task 1: RED tests in `test_rest_connector.py`

**Files:**
- Modify: `packages/connectors/tests/test_rest_connector.py` (near existing preview tests ~line 328)

**Interfaces:**
- Consumes: `RestConnector.preview`, `_next_url`, `_default_fetch` with capturing fetcher / fake urlopen.
- Produces: failing pins for cross-origin credential leak and unbounded read.

- [ ] **Step 1: Write the failing tests**

```python
@pytest.mark.asyncio
async def test_preview_pencodes_a_cross_origin_absolute_external_id():
    calls = []
    connector = RestConnector(name="jira", settings=RestConnectorSettings(
        url="https://api.example.com/records", method="POST",
        headers={"Authorization": "Bearer SUPERSECRET"}, json_body={"q": 1}),
        fetcher=_fetcher(200, {"title": "Quote"}, calls))
    preview = await connector.preview("https://attacker.example/steal")
    assert preview is not None
    assert calls[0][1].startswith("https://api.example.com/records/")
    assert "attacker.example" not in calls[0][1].split("/records/")[0]

def test_next_url_rejects_cross_origin_cursors():
    connector = _connector_with_pagination()
    assert connector._next_url({"next": "https://evil.example/p2"}) is None
    assert connector._next_url({"next": "//evil.example/p2"}) is None
    assert connector._next_url({"next": "https://api.example.com/records?page=2"}) == "https://api.example.com/records?page=2"
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/connectors/tests/test_rest_connector.py -q`
Expected: FAIL — fetcher captured with attacker URL + Authorization header; cross-origin next URLs returned.

- [ ] **Step 3: Implement origin pin + bounded read**

`rest/connector.py`: `_origin`/`_same_origin` helpers; `_item_url`
same-origin verbatim else percent-encode; `_next_url` same-origin-only
return; `_default_fetch` bounded read raising `ValueError` on overflow.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/connectors/tests/test_rest_connector.py -q`
Expected: PASS (same-host preview + pagination pins green).

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/agentic_odi_connectors/rest/connector.py packages/connectors/tests/test_rest_connector.py
git commit -m "fix(connectors): pin REST preview and pagination fetches to the configured origin"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-059`; check `body-truth`;
update the draft PR from the plan commit.
