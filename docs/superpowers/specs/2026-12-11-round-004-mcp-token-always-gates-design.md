# Round 4 design: the MCP endpoint must gate on first boot, not only when a token already exists

**Status:** approved by the round directive (next queued flaw from the
Round 1 audit). Fresh branch from `origin/main`; PRs #1448–#1450 screened.

## Screening

Rounds 1–3 touched only `packages/core` (strategy gate, `update_outcome`
ordering, confidence classification). Round 4 touches
`apps/mcp-server`, `apps/studio-api` chat, `apps/cli` MCP clients, and
`docs/architecture/trust-boundaries.md` — none of rounds 1–3's files.

## The flaw (intended vs implemented)

Intent, `docs/architecture/trust-boundaries.md:73-75`: "Every `/api` route
on the sidecar **and the MCP HTTP endpoint** answer `401` unless the
request carries `Authorization: Bearer <token>`." Intent,
`trust-boundaries.md:41-47`: the token is "issued lazily by whichever
local process starts first and reused by the rest."

Implementation:

- MCP server participant — `main()` (`mcp_server.py:2682-2683`):
  `token = _configured_token()` returns `""` when no file exists yet, and
  the app is served with **no auth middleware at all** for the life of the
  process. The issuing helper `_studio_token()` (`:136-162`) exists but
  `main()` never calls it. The comment at `:2678-2681` states the
  rationale (minting would 401 documented boots) — but that rationale
  contradicts the trust-boundaries guarantee, and the documented launcher
  guarantees the bad order: `scripts/dev.py:107-110` starts MCP, sleeps 2s,
  then starts the sidecar (which mints at `app.py:361`). Fresh install via
  the documented path → MCP ungated until restart, forever. Any local
  process can call destructive tools (`delete_job`, `import_survey`, …)
  with no credential; loopback binding limits this to local principals,
  which is exactly the shared-machine threat the `0600` token file exists
  for (`trust-boundaries.md:79-82`).
- Sidecar chat participant — `chat.py:974` builds
  `McpClient(request.mcp_url)` with no headers, while canvas passthrough
  (`mcp_data.py:34-38`) reloads the token per call and sends it. So in the
  gated topology every chat turn dies `MCP_UNREACHABLE` (caught at
  `chat.py:976-986`) while canvas works. The only de-facto way to make chat
  work today is the ungated server — users are pushed to disable the
  documented boundary.
- CLI participants — `backend.py:1689` and `chat.py:286,593` connect
  without the header; `trust-boundaries.md:128-130` already concedes they
  "are refused by a gated server". Making the gate unconditional without
  fixing the CLI would turn that conceded partial breakage into total
  `--backend mcp` breakage, so the CLI must present the token when one has
  been issued.

Reproduced on `origin/main`: with `AGENTIC_ODI_STUDIO_TOKEN` pointing at an
absent file, `main()` (uvicorn captured) serves a bare
`StarletteWithLifespan`, `isinstance(app, _AuthMiddleware)` is `False`, and
no token file is issued.

Refutation checked: "minting at MCP startup breaks documented boots" —
the documented boots are the launcher (sidecar mints seconds later and, after
this fix, chat/CLI/canvas all present the shared file token) and raw
`python -m agentic_odi_mcp_server` smoke checks, which will now correctly
answer `401` to unauthenticated callers; the server still starts and serves.
In-memory `Client(mcp)` test/embed paths are unaffected (no HTTP).

## Decision

1. **MCP server always gates.** Extract `_http_app()` in `mcp_server.py`:
   `_AuthMiddleware(mcp.http_app(), _studio_token())` — issue-or-load at
   startup (first starter issues, per the doc), always wrap. `main()`
   serves `_http_app()`. Startup-issue (not per-request resolution) keeps
   one authoritative in-memory token, fails fast on an unwritable token
   path, and matches the sidecar's `load_token() or issue_token()` at
   `app.py:361`.
2. **Chat reuses the canonical token client.** `chat.py` builds its MCP
   client through `mcp_data._client` (the builder canvas already uses,
   which reloads the token per call) instead of a bare `McpClient(url)`.
3. **CLI presents the issued token when one exists.** One helper in
   `apps/cli/backend.py` (load-only: reads the same env/path convention,
   never mints) builds a `StreamableHttpTransport` with the
   `Authorization` header when a non-empty token file is present;
   `_call_mcp` and CLI chat connect/reconnect go through it. No token file
   → no header (unchanged behaviour against ungated/foreign servers).
4. **Docs follow.** `trust-boundaries.md` "What this does not do" CLI
   sentence is updated: CLI clients now present the issued token; they are
   still refused when no token has been issued or the server runs a
   different install's token.

## Reuses

```text
Reuses: _studio_token issue-or-load (mcp_server.py:136), _AuthMiddleware (mcp_server.py:165), mcp_data._client token client (studio-api mcp_data.py:34), StreamableHttpTransport headers seam (fastmcp, already used by mcp_data)
Near-duplicates considered: token-path reading in CLI backend.py restates the env/default path — the established mirror convention (mcp_server.py:115-118 restates studio-api's modes because apps may not import each other); a core-shared token helper unifying all three readers/issuers is recorded below as a follow-up round, not smuggled into this fix
New code and why: none in spirit — _http_app seam and CLI transport helper are small wrappers over existing pieces, each in its owning module
Provenance: n/a — nothing copied
```

## Non-goals

- Unifying token issuance/path resolution into `packages/core` (single
  source of truth): desirable, but its own round touching all three apps'
  token tests; this round keeps each app's existing mirror.
- The concurrent-first-issue split-brain race in `_studio_token`/
  `issue_token` (check-then-truncate without `O_EXCL`): pre-existing,
  below the audit's top-3 cut, sequential launcher avoids it; recorded as
  a later round candidate.
- Browser `localStorage` token seeding (open item in trust-boundaries).
- External MCP servers the CLI/connectors talk to: headers are sent only
  from the local token file; a foreign ungated server ignores them,
  a differently-gated one refuses as before.

## Verification

Red-first tests per participant (server `_http_app()` issues + 401s;
chat uses the token client; CLI presents the file token), updated
`_configured_token` patch seams in existing main tests, then touched-area
suites, `verify.py --changed`, and `--default` before ready-for-review.
