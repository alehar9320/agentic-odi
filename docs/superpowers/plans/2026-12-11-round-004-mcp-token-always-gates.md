# Round 4 (MCP token always gates) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** The MCP HTTP endpoint answers `401` to unauthenticated callers from the first boot on a fresh install, and every shipped local client (sidecar chat, CLI backend, CLI chat) presents the shared per-install token.

**Architecture:** `mcp_server._http_app()` wraps `mcp.http_app()` in `_AuthMiddleware` with the issue-or-load `_studio_token()` unconditionally (mirroring the sidecar's `load_token() or issue_token()`); studio chat builds its client via the existing `mcp_data._client`; CLI gains one load-only token-header helper in `backend.py` whose `StreamableHttpTransport` both CLI entry points use.

**Tech Stack:** Python 3.10+, FastMCP/ASGI middleware, Starlette `TestClient`, pytest (`monkeypatch` seams in each app's existing test style).

**Spec:** `docs/superpowers/specs/2026-12-11-round-004-mcp-token-always-gates-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–3 (`packages/core` strategy/trust/ordering changes) — touch none of those files.
- Reuse ladder: no new dependency. Reuses: `_studio_token`, `_AuthMiddleware`, `mcp_data._client`, `StreamableHttpTransport`. Provenance: n/a.
- TDD per task: write the failing test, watch it fail for the stated reason, then implement.
- Sandbox disk is nearly full: free `/tmp/pytest-of-agent` between runs; never delete other worktrees.

## Review Focus

- Fresh install (`AGENTIC_ODI_STUDIO_TOKEN` → absent file): server issues the file at startup (0600) and unauthenticated HTTP answers 401; authenticated request passes the gate (non-401 from the MCP app itself).
- Pre-existing token file: `_http_app()` reuses it verbatim — no rotation (sidecar/chat keep working).
- Sidecar-first topology: token already issued by the sidecar; MCP startup loads the same value.
- Chat turn against a gated server: client built via `mcp_data._client` carries `Authorization: Bearer <load_token()>` (header behaviour itself pinned by existing `test_studio_mcp_data.py:425-453`).
- CLI with token file present: transport headers carry the bearer token; with no file: no header (unchanged behaviour, foreign/ungated servers unaffected).
- In-memory `Client(mcp)` paths (most tests, examples): no HTTP, no token, unchanged.
- Token file empty/whitespace: `_studio_token()` already treats as unissued and mints — gate still applies.

---

### Task 1: MCP server always gates (`_http_app` seam)

**Files:**
- Modify: `apps/mcp-server/src/agentic_odi_mcp_server/mcp_server.py:2665-2684` (`main`), add `_http_app()` above `main`
- Test: `apps/mcp-server/tests/test_tool_branches.py:219-244` (update `_capture_uvicorn` patch seam), `apps/mcp-server/tests/test_tool_spec_validation.py:72-80` (update patch seam), `apps/mcp-server/tests/test_studio_token.py` (new `_http_app` tests)

**Interfaces:**
- Consumes: `_studio_token() -> str` (issue-or-load, `:136`), `_AuthMiddleware(app, token)` (`:165`), `mcp.http_app()`.
- Produces: `_http_app() -> ASGIApp` (always `_AuthMiddleware`-wrapped); `main()` serves `_http_app()`.

- [ ] **Step 1: Write the failing tests**

In `test_studio_token.py` (env `AGENTIC_ODI_STUDIO_TOKEN` → absent `tmp_path` file):

```python
def test_http_app_issues_and_gates_on_first_boot(tmp_path, monkeypatch) -> None:
    monkeypatch.setenv("AGENTIC_ODI_STUDIO_TOKEN", str(tmp_path / "studio-token"))
    app = mcp_server._http_app()
    assert isinstance(app, mcp_server._AuthMiddleware)
    token_file = tmp_path / "studio-token"
    assert token_file.is_file()
    with TestClient(app, raise_server_exceptions=False) as client:
        assert client.post("/mcp", json={}).status_code == 401
        assert client.post("/mcp", json={}, headers={"Authorization": f"Bearer {app.token}"}).status_code != 401
```

Plus: pre-existing token file is reused unrotated. Update the two existing
`main` tests to patch `_studio_token` (returning `"test-token"`) instead of
`_configured_token`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/mcp-server/tests/test_studio_token.py apps/mcp-server/tests/test_tool_branches.py apps/mcp-server/tests/test_tool_spec_validation.py -q`
Expected: FAIL — `_http_app` does not exist yet (AttributeError); existing main tests still pass against `_configured_token` patches until Task 1 Step 3 updates production code (update their patches in this step's commit together with the fix, per Step 4).

- [ ] **Step 3: Implement**

Add `_http_app()` returning `_AuthMiddleware(mcp.http_app(), _studio_token())`
with a comment stating the gate is unconditional per trust-boundaries.
`main()` calls `uvicorn.run(_http_app(), ...)` and drops the
`_configured_token()` conditional and its comment. (`_configured_token`
stays — other callers/tests may use it; grep before removing anything.)

- [ ] **Step 4: Run tests to verify they pass, then commit**

Run: `uv run pytest apps/mcp-server/tests -q`
Expected: PASS.
Commit: `fix(mcp-server): always gate the HTTP endpoint with the issued token`

### Task 2: Studio chat presents the token (reuse `mcp_data._client`)

**Files:**
- Modify: `apps/studio-api/src/agentic_odi_studio_api/studio/chat.py:36` (import) and `:974` (client construction)
- Test: `apps/studio-api/tests/test_studio_chat_stream.py` (`_install` at :126-135 and the second patch site at :864 — retarget from `chat.McpClient` to `mcp_data.McpClient`; `_Mcp.__init__` at :62 accepts the transport object)

**Interfaces:**
- Consumes: `mcp_data._client(url) -> McpClient` (reloads `load_token()` per call, `mcp_data.py:34`).
- Produces: chat turn's `mcp_client` built via `_mcp_client(request.mcp_url)` (imported alias in `chat.py`).

- [ ] **Step 1: Write the failing wiring test**

Patch `chat._mcp_client` with a recording fake returning the existing `_Mcp`
double; run one `_collect(_request())` turn via `_install`-style setup;
assert the fake was called with the request's MCP URL and tools were listed
from its return. (Header carriage itself is already pinned for `_client` by
`test_studio_mcp_data.py:425-453`; this pins that chat *uses* that builder.)

- [ ] **Step 2: Run to verify it fails**

Run: `uv run pytest apps/studio-api/tests/test_studio_chat_stream.py -q -k token_client`
Expected: FAIL — `chat` has no `_mcp_client` yet and builds a bare client.

- [ ] **Step 3: Implement + retarget existing patches**

In `chat.py`: import `_client as _mcp_client` from
`agentic_odi_studio_api.studio.mcp_data`; replace
`McpClient(request.mcp_url)` with `_mcp_client(request.mcp_url)`; remove the
now-unused `from fastmcp import Client as McpClient` if no other use remains
(grep first). In tests: `_install` and the :864 site patch
`mcp_data.McpClient` (the class `_client` constructs) instead of
`chat.McpClient`, and patch `mcp_data.load_token` to `None` for hermeticity
unless the new test sets a token; `_Mcp.__init__` parameter renamed to
accept the transport.

- [ ] **Step 4: Run tests, commit**

Run: `uv run pytest apps/studio-api/tests/test_studio_chat_stream.py apps/studio-api/tests/test_studio_mcp_data.py -q`
Expected: PASS.
Commit: `fix(studio-api): chat presents the sidecar token to the MCP server`

### Task 3: CLI presents the issued token when one exists

**Files:**
- Modify: `apps/cli/src/agentic_odi_cli/backend.py` (helper + `_call_mcp` transport, ~:1680), `apps/cli/src/agentic_odi_cli/chat.py:286-289,593` (connect + reconnect)
- Test: `apps/cli/tests/test_backend_edges.py` (near `_Client` fake at :233)

**Interfaces:**
- Consumes: token file at `$AGENTIC_ODI_STUDIO_TOKEN` or `~/.config/agentic-odi/studio-token` (same convention as `mcp_server._token_path` / `studio/paths.token_path`); `StreamableHttpTransport(url, headers)` from `fastmcp.client.transports` (lazy import, like `Client` today).
- Produces: `backend._mcp_headers() -> dict[str, str] | None` (load-only, never mints) and `backend._mcp_transport(url)`; `chat.py` imports `_mcp_transport` lazily (existing precedent at `chat.py:539`).

- [ ] **Step 1: Write the failing tests**

With env token path → tmp file containing `tok123`: `_call_mcp` (fake
`fastmcp.Client` capturing its first argument) receives a transport whose
`headers == {"Authorization": "Bearer tok123"}`. With the file absent:
transport `headers is None`. (Real `StreamableHttpTransport` stores
`.url`/`.headers`; construct it for real in the fake's capture.)

- [ ] **Step 2: Run to verify they fail**

Run: `uv run pytest apps/cli/tests/test_backend_edges.py -q -k token`
Expected: FAIL — current `_call_mcp` passes the raw URL string to `Client`.

- [ ] **Step 3: Implement**

In `backend.py`: `_studio_token_path()` + `_mcp_headers()` (stdlib only;
mirror comment citing the other two restatements) and `_mcp_transport(url)`
lazy-importing `StreamableHttpTransport`. `_call_mcp` constructs
`Client(_mcp_transport(mcp_url), timeout=..., init_timeout=...)`. In
`chat.py`: `_try_connect_mcp` and the reconnect site construct
`Client(_mcp_transport(url))` via a lazy backend import.

- [ ] **Step 4: Run tests, commit**

Run: `uv run pytest apps/cli/tests/test_backend_edges.py apps/cli/tests/test_backend.py -q`
Expected: PASS.
Commit: `fix(cli): present the issued studio token to the MCP server`

### Task 4: Docs, verify, PR

**Files:**
- Modify: `docs/architecture/trust-boundaries.md:126-130` (CLI sentence in "What this does not do")

- [ ] **Step 1: Update the doc sentence**

CLI MCP clients now present the issued token when the token file exists;
they are still refused when no token has been issued yet or the server
runs a different install's token. Keep the browser-seeding gap text intact.

- [ ] **Step 2: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`
Expected: PASS; then `uv run python scripts/verify.py --default` before
ready-for-review. Report tiers honestly in the PR body.

- [ ] **Step 3: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main`;
check `body-truth`; update the draft PR created from the plan commit;
convert out of draft only after `--default` passes.
