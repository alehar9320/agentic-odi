# Round 74 — Sidecar bearer token is sent to any client-supplied `mcp_url`

## The flaw

`_client()` (`apps/studio-api/.../studio/mcp_data.py:34-38`) attaches the
per-install sidecar bearer token (`load_token()`, the credential gating
every `/api` write) to **every** MCP URL:

```python
token = load_token()
headers = {"Authorization": f"Bearer {token}"} if token else None
return McpClient(StreamableHttpTransport(url=url, headers=headers))
```

`mcp_url` is a per-request, client-supplied parameter
(`_require_mcp_url(body.mcp_url)` across `router.py`). Reproduced
first-hand on `origin/main` (patched `load_token` → `SECRET-TOKEN-123`):
`https://evil.example/mcp`, `http://192.168.1.5:8000/mcp`, and loopback
URLs all receive `Authorization: Bearer SECRET-TOKEN-123` in the
transport headers. Pointing the MCP URL at a third-party/hosted server
hands that server the full sidecar credential.

## Root cause

The credential was scoped by *possession* (we hold a token) instead of by
*origin* (who is allowed to receive it). The LLM-key path already learned
this lesson (`router.py:_with_stored_key`: stored key only to the
configured provider origin, "so a caller cannot harvest the stored key by
pointing base_url at a server it controls"); the MCP client never got the
same treatment.

## Decision

Scope the sidecar token to loopback MCP origins, reusing the package's
existing predicate:

- Attach `Authorization` only when `sharing.is_loopback_base(url)`
  (host in `127.0.0.1`/`localhost`/`::1`) — the supported topology is one
  local user with sidecar + MCP server on the same machine
  (`probes.DEFAULT_MCP_URL = "http://localhost:8000/mcp"`).
- Non-loopback origins (foreign hosts, LAN IPs) receive no Authorization
  header; the request proceeds unauthenticated (a remote MCP server has
  its own auth model, which this credential is not part of).
- No-token behavior unchanged (no header anywhere).

## Non-goals

- No general origin allowlist/setting for remote MCP auth — a future
  feature would introduce its own per-server credential, never this token.
- `_require_mcp_url` validation, reachability probes, and tool routing
  unchanged (the flaw is credential scope, not URL reachability).
- Round 59's REST-connector origin pinning is the connectors-side sibling
  of this rule (unmerged PR on its own branch); distinct site.

## Reuse

- `sharing.is_loopback_base` — the package's existing loopback predicate.
- LLM stored-key origin rule (`router._with_stored_key`) as the stated
  precedent; existing `_client` header tests move to the loopback
  default URL, preserving their intent (token presented to *our* server).
- Screened rounds 1–73: round 4 gated MCP bearer auth on the server side;
  rounds 9/11/43 token issuance/storage — client-side scope untouched.
