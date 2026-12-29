# Trust boundaries

Agentic ODI runs as several processes on one machine (and, optionally, one
proxied process in the cloud). This document says what each one may reach, where
the credentials are, and what crosses each wire — including the places where the
boundary is deliberately absent.

## The processes

| Process | Runs where | Can reach |
|---|---|---|
| **CLI** (`agentic_odi_cli`) | terminal | local SQLite (`~/.agentic-odi/odi.db`), the user's config directory, MCP over HTTP, the LLM endpoint |
| **MCP server** (`agentic_odi_mcp_server`) | `:8000/mcp` | the same SQLite store; no outbound LLM calls |
| **Studio API** (`agentic_odi_studio_api`) | `127.0.0.1:8100` | the ODI store, `~/.agentic-odi/studio.db` for conversation and PM memory, MCP, the LLM, connector endpoints |
| **Studio SPA** | browser or Tauri webview | the sidecar origin; the model endpoint the person configures, when no sidecar answers; browser storage for settings and session context |
| **Cloudflare Worker** | edge | `SIDECAR_URL` and static assets |
| **Tauri shell** | desktop | spawns the sidecar, reads the local filesystem, contacts the release endpoint for updates |

The dependency direction is enforced in code: the SPA never talks to MCP
directly, and its own APIs live on the sidecar. With no sidecar, a chat turn
goes from the browser straight to the model endpoint the person configured
(`apps/studio/src/bff/chat/orchestrator.ts`), carrying the key the browser holds.

## Credentials

- **LLM key.** Resolution order is `AGENTIC_ODI_API_KEY`, then `api_key` in the
  plaintext profile at `~/.config/agentic-odi/llm_profile.json`, then the
  literal `local` for self-hosted models (`apps/cli/src/agentic_odi_cli/chat.py:90-94`).
  The sidecar resolves the same values and does **not** return the key from
  `GET /api/config` (`studio/probes.py:37-49`); that route reports only whether a
  key is set and when. With no sidecar, a key the person remembers is held in
  the browser's own store instead (see "What this does not do"). A key entered
  in Settings is written to the sidecar's write-only store
  (`studio/secrets.py`), a `0600` JSON file the sidecar owns, and every request
  that would carry an empty key is filled from that store (then the profile
  default). A key a previous version left in `localStorage` is migrated to the
  store on first load and deleted.
- **Connector tokens.** A connector config names the environment variables it
  needs and expands `${VAR}` at call time
  (`packages/connectors/src/agentic_odi_connectors/models.py:56-64`,
  `mcp/connector.py:78-89`). The app stores names, not values.
- **OAuth tokens.** FastMCP's client cache is in memory for the life of one CLI
  process, so an OAuth connector may ask for consent again on the next command.
- **The per-install sidecar token.** 32 random URL-safe bytes in the profile
  directory (`studio-token` under `config_dir()` — `$XDG_CONFIG_HOME/agentic-odi/`
  when set, else `~/.config/agentic-odi/`; override with
  `AGENTIC_ODI_STUDIO_TOKEN`, which names the file, not the value), issued
  lazily by whichever local process starts first and reused by the rest.
  Path resolution lives in `agentic_odi_core.paths.sidecar_token_path` (using
  `config_dir()`), and loading/issuance live in
  `agentic_odi_core.sidecar_token` (`load_sidecar_token` /
  `issue_sidecar_token`); the sidecar, MCP server, and CLI all import that one
  implementation. It is a shared local secret, not an identity: every holder
  of the file has the same rights.
- **MCP URL.** A request argument or `AGENTIC_ODI_MCP_URL`; not a secret.

## What crosses each wire

- **SPA → sidecar:** JSON over HTTP and server-sent events on `/api/*`. The SPA
  attaches the sidecar token from the `studio.token` key in `localStorage`
  (`apps/studio/src/api/studioApi.ts`). The desktop shell seeds that key from
  the `studio_token` command before React renders, and the Vite dev proxy
  injects the token server-side for `dev:full`; neither path exists in the
  production build or the hosted Worker, which keep the token out of the
  browser. The one exception to "no secrets in the browser" is the LLM key
  described above.
- **Sidecar → MCP:** JSON-RPC tool calls, carrying the same token.
- **Sidecar → LLM:** OpenAI-compatible HTTP chat completions.
- **Worker → sidecar:** the worker forwards `/api/*` to `SIDECAR_URL`
  (`infra/cloudflare/worker.ts:349-369`). It forwards an explicit allowlist —
  `Authorization`, `Content-Type`, `Accept`, `Accept-Language`, and
  `X-Request-ID` — and nothing else: no `Cookie`, `Origin`, `Referer`, or
  custom header a browser extension adds. It does not authenticate the client
  itself.
- **Tauri → GitHub releases:** fetches `latest.json`, verifies the artifact
  signature against the key pinned in `tauri.conf.json`, and stages an update
  only after verification.

## Controls that exist

- **Loopback binding.** The sidecar listens on `127.0.0.1:8100`. FastMCP's HTTP
  server defaults to loopback as well. Neither is meant to be exposed directly.
- **Per-install bearer token.** Every `/api` route on the sidecar and the MCP
  HTTP endpoint answer `401` unless the request carries
  `Authorization: Bearer <token>` with the issued key. `/health` and the static
  shell stay open, because the deployment's readiness probe and the browser's
  first request need them. The comparison is constant-time, and the token is
  never read from a URL or a query string. The token file in the profile
  directory is written with mode `0o600` inside a `0o700` directory
  regardless of the process umask, and a token that was issued before that
  fix is tightened on read without being rotated
  (`agentic_odi_core.sidecar_token:TOKEN_FILE_MODE`, `load_sidecar_token`).
- **CORS allow-list.** The sidecar accepts `tauri://localhost`,
  `localhost:5173`, `127.0.0.1:5173`, `localhost:8100`, and `127.0.0.1:8100`,
  without credentials (`app.py:38-45`, `:211-213`).
- **Hosted topology.** The Cloudflare setup tunnels the sidecar, not MCP; the
  MCP port stays local.
- **Signed updates.** The desktop updater verifies signatures before staging.
- **Prompt-level consent.** Conversational writes pause for an approval card; see
  [Consent and approvals](consent.md).
- **Scoped share tokens.** `POST /api/share` mints one `odi_sh_…` token for a
  single artifact; only its SHA-256 hash is stored in `studio.db`, the read
  compares it in constant time, and expiry (7 days by default, 30 at most) and
  revocation are checked on every read. The token is a bearer capability for one
  record and its own evidence — never the canvas, the memory, a conversation, or
  a connector secret — and every dead token answers the same `404`. See
  [Running the Living Studio](../living-studio.md#sharing-one-artifact).
- **URL-fragment snapshots (no sidecar).** When no sidecar is reachable,
  `ShareAction` encodes a read-only landscape snapshot into the URL fragment
  (`/shared#s=…`, or downloads a self-contained HTML file when larger than
  8,000 characters). Browsers never transmit the `#s=` fragment over HTTP, so
  snapshot data never reaches the Cloudflare Worker or any server. Evidence
  quotes are omitted by default unless the sender opts in; unlike sidecar
  tokens, snapshot links cannot be revoked and never update when the sender
  edits.
- **Focus is a pointer, never prose.** A chat turn may carry `focus: {kind, id}`
  for the record the person selected, and `FocusRef` rejects any extra key
  (`schemas.py`). The sidecar re-reads that id from its own store before the
  model sees a word of it, and adds nothing for an id it does not hold
  (`chat.py:_focus_context`). The browser therefore cannot author the sentence
  the model reads about a record, and the fallback tiers, which never receive
  this context, cannot be fed client text through it.

## What the alternatives were

- **No token at all.** The position this document held until
  [#575](https://github.com/alehar9320/agentic-odi/issues/575): the sidecar
  serves one person on loopback, so the setup cost lands on every local run for
  little gain. It stops being true the moment the sidecar is reachable
  off-host, which the Cloudflare tunnel already does.
- **Keep the LLM key server-side.** The SPA only needs to display and change it;
  the sidecar owns the value and never returns it. This gap, tracked by
  [#90](https://github.com/alehar9320/agentic-odi/issues/90), is closed by the
  write-only store in `studio/secrets.py`: `GET /api/config` reports only
  `model_key.configured`/`set_at`, and `PUT /api/settings/model-key` writes the
  value without echoing it.
- **Worker-side authentication.** The worker forwards headers rather than
  terminating auth, so the hosted path is only as protected as the sidecar.

## What this does not do

- It does not say *who* holds the sidecar token. Any process that can read the
  profile directory has the same rights as the Studio.
- It does not yet put the key where every client can find one. The browser
  reads `studio.token` from `localStorage`; the desktop shell seeds it from the
  token file before the app renders, and `npm run dev:full` gets it through the
  Vite proxy. The hosted Worker and production browser builds have no such
  seeder, so they must not receive the local credential. The CLI's own MCP
  clients (`apps/cli/src/agentic_odi_cli/backend.py`, `chat.py`) present the
  issued token only to loopback MCP URLs when the token file exists; they are
  still refused by a gated server when no token has been issued yet or the
  server runs a different install's token, and a remote MCP URL never receives
  the local credential.
- It does not encrypt data at rest. The SQLite databases and the LLM profile are
  plaintext files in the user's home directory.
- It does not sandbox connector code or the LLM's network egress beyond the
  endpoints the config names.
- It keeps the LLM key out of the browser when a sidecar is present (the
  sidecar's write-only store holds the value), but it does not persist approval
  decisions. When no sidecar answers, the hosted page's Model section is in
  browser mode: the key is held in the tab's memory only and is never written
  to localStorage, sessionStorage, or the browser secret store, and it is
  cleared on reload and close.
- When a sidecar is reachable but its key endpoint is not, the key field can
  fall back to the browser store instead (#1285): AES-GCM ciphertext in
  IndexedDB under a non-extractable `CryptoKey`
  (`apps/studio/src/bff/secrets/browserSecretStore.ts`), session-only by
  default. It protects the key in exports and on disk; it does not protect
  against a compromised page or browser extension, and the plaintext never
  enters an export, diagnostics, `storageFacts`, a log, or `localStorage`.
- It is not a multi-tenant boundary: one running sidecar serves one person.
