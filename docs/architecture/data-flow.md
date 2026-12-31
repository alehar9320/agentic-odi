# Data Flow

## The Shape

Connectors are the only way data enters from outside the local store. Reads
project the same repository three ways, and every write emits signals.

```mermaid
flowchart LR
    subgraph inbound["The only path in from outside"]
        SOURCE["Connector endpoint: MCP client or REST call"]
        BATCH["IngestBatch — normalized records"]
        SINK["IngestSink — in-process, dies with the command"]
        DRAFT["EvidenceDraft — connectors mapping"]
        SOURCE --> BATCH --> SINK -->|drafts_from_batch| DRAFT
    end

    DOMAIN["ODIService — validation, dedupe, idempotent promotion"]
    STORE[("SQLiteRepository — append-only event log + snapshots")]
    DRAFT -->|add_evidence| DOMAIN --> STORE

    GATE{"Approval gate — sidecar chat only"}
    CHAT["Chat tool loop — /api/chat"]
    LLM["OpenAI-compatible LLM"]
    SPA["Studio SPA"]
    CLI["CLI"]
    MCP["MCP tools"]

    CHAT <--> LLM
    SPA -->|"/api/chat"| CHAT
    GATE -.->|an approval card pauses the turn| CHAT
    CHAT -->|local backend direct, mcp backend via MCP| DOMAIN
    CLI -->|local or mcp| DOMAIN
    MCP --> DOMAIN
    SPA -->|"/api/canvas, /steps, /outcomes"| DOMAIN

    STORE -->|read-through state| PROJ["Pydantic models — outcomes ranked by opportunity score"]
    PROJ --> SPA
    PROJ --> CLI
    PROJ --> MCP

    DOMAIN -->|every write| SIGNAL["Signals — record_signal"]
    SIGNAL --> FEED["CatchUpFeed — odi signals unread"]

    STORE -.->|turn citations name evidence ids, no foreign key| MEMDB[("studio.db — PM memory")]
    MEMDB -.->|bounded context| CHAT
```

The detail is below; this is the shape the rest of the document explains.

## Sources of Truth

| Layer | Owns | Persists |
|---|---|---|
| `packages/core` | `Job`, `Step`, `Outcome`, `CustomerOutcome`, `Decision`, `Bet`, `ScoreSnapshot`, `Segment`, `Strategy`, `Signal`, `Conversation`, `Message`, `Observation`, `Brief`, `ODIService`, repository protocol | SQLite event log + snapshots |
| `apps/mcp-server` | MCP tool adapters over `ODIService` | `build_repository()` selects SQLite in production and in-memory for `AGENTIC_ODI_DB=:memory:` |
| `apps/studio-api` | Studio API, canvas projection, chat tool loop, conversation history, PM memory | The same repository for the canvas, the brief and the agent-written observations; the Studio's own thread and memory panel in `~/.agentic-odi/studio.db`; the provider key in the profile directory's `studio-secrets.json` (`0600`) |
| `packages/connectors` | Connector protocol, presets, record mapping | Shared `connectors.json` registry; ingested batches land in an in-process sink |
| `apps/studio` | Presentation state, the visible conversation path, optimistic canvas updates; the conversation runtime is assistant-ui | IndexedDB (`agentic-odi-studio`) plus named `localStorage` keys — see Storage facts below |
| `apps/cli` | Terminal rendering, local/remote backend selection | SQLite directly for `local`, no local writes for `mcp` |

## Storage facts

`apps/studio/src/bff/storageFacts.ts` answers "where does my data live and how
big is it" from one selector, so whatever renders the answer does not re-derive
it. `storageFacts(store)` reads the store's own snapshot and reports
`{engine, database, bytes, records, lastWrite, persistent}`; `localStorageFacts()`
reports the app's `localStorage` keys with their byte sizes.

Three constraints shape what it is allowed to say:

- `database` is imported from `apps/studio/src/bff/store/indexedDbStore.ts`, not
  restated there — the name is defined once in
  `apps/studio/src/bff/store/migrations.ts` and re-exported. A memory store
  reports `null` and `persistent: false`, because nothing in it survives the tab.
- `lastWrite` is derived. The `meta` store holds only a sequence counter, so no
  write time is recorded anywhere to read; the selector takes the newest
  `updated_at` across jobs, steps, outcomes, observations, and conversations,
  with turn `created_at` as the remaining source.
- `bytes` is the origin's usage from `navigator.storage.estimate()` where the
  browser offers one, and the string `"unknown"` where it does not — never a
  zero that reads like an empty database.

No stored value is ever read. `studio.settings` holds the LLM key (see
[Trust boundaries](trust-boundaries.md)), so the inventory names keys and sizes
and stops there. `APP_STORAGE_KEYS` and `APP_STORAGE_PREFIXES` are that
inventory, and a test fails when a writer uses a `studio.*` or `agentic-odi.*`
key that the inventory does not cover.

A full origin is a fourth fact, and it changes the write path rather than the
inventory. `apps/studio/src/bff/store/storageFull.ts` wraps every store write;
the first `QuotaExceededError` (or the Firefox `NS_ERROR_DOM_QUOTA_REACHED`)
becomes one `StorageFullError`, and the guard pauses every later write before it
reaches IndexedDB. Reads are not routed through the guard, so the work already
stored stays readable and exportable, and the Studio raises one `storage-full`
notice whose only action is Export. Nothing is cleared to make room, and a quota
failure is never retried on a timer — the pause clears when the person frees
space or takes the work with them.

## Runtime facts

`apps/studio/src/bridge/runtime.ts` answers "which host am I in?" from one pure
`detectRuntime(env)`, with `runtimeFacts()` as the only impure edge. The answer is
`{host, install, originClass, apiTransport, offlineShell, platform, version,
label}`: host is `desktop` (Tauri) or `browser`; install is `installed` or `tab`;
origin class is `loopback` or `remote`; transport is `sidecar-direct` for the
desktop app and `same-origin` for a page. `isInstalled()` and `isTauri()` feed it,
and `isInstalled()` no longer depends on a pending install prompt.

Settings → About and the diagnostics bundle (`app.runtime`) read the same facts,
so they cannot disagree; the bundle carries no hostname or key. Host decides the
API base only — nothing reads model availability from it.

## Write Paths

One logical operation is one SQLite transaction (#473): the service
methods that write several records (`promote_evidence`, `add_job`,
`update_outcome`, `update_step`, `save_segment`, survey import and
commit, candidate merge) run inside `Repository.transaction()` — the
`@_transactional` decorator (or an explicit `with` block where the
method validates first) in `services.py` over
`IntentStore.write_transaction()` —
so the event log gains every event of the operation or none, and a
failed write cannot leave a signal describing a change that never
landed. Single-event writes keep the plain append path.

### Studio in a browser (browser primary, sidecar when reachable)

The SPA chooses one data port per runtime from the capability probe
(`apps/studio/src/api/dataPort.ts`). The desktop app, or a browser with any
`sidecar-*` capability available, keeps the sidecar-first path. A hosted page
whose sidecar capabilities all answer `unavailable` selects `local` and calls
`StudioBff` directly, so a create or an update makes zero `/api` data calls and
the receipt reads "saved on this device". While the probe has not answered
(`unknown`) the SPA keeps the sidecar-first path, so a slow probe never routes
work to the wrong store.

```text
apps/studio SPA (dataPort = local)
  -> StudioBff -> LocalDataService / LocalMemoryService
  -> IndexedDB (no outbox row: nothing will sync)

apps/studio SPA (dataPort = sidecar)
  -> /api/* -> sidecar
  -> on a transport failure: StudioBff + outbox row (pending)
```

### Local CLI

```text
agentic-odi customer-outcomes add
  -> LocalBackend
  -> ODIService
  -> SQLiteRepository
  -> IntentStore (append) + snapshot refresh
```

### MCP

```text
MCP client / Studio MCP mode / CLI --backend mcp
  -> FastMCP tool
  -> ODIService
  -> configured Repository
```

`apps/mcp-server` builds its repository in `main()` through the composition root `configure()`, not at import: importing the module has no side effects. Production uses SQLite; tests call `configure(InMemoryRepository())` and never depend on import order.

The thread, the observations and the brief are on that contract too —
`list_conversations`, `get_conversation`, `list_observations` and
`get_brief`/`save_brief` — and are persisted as events, so a caller that holds
the ODI service reads them without opening the Studio's own `studio.db`.

### Studio API

```text
apps/studio SPA
  -> /api/canvas, /api/steps, /api/outcomes
  -> backend=local: ODIService -> Repository
  -> backend=mcp:   call_mcp_tool -> MCP server -> ODIService -> Repository

apps/studio SPA
  -> /api/chat
  -> stream_chat -> OpenAI-compatible LLM -> MCP tool calls
  -> StudioMemory (conversation turns + remembered observations)

apps/studio SPA
  -> GET /api/compare, /api/roadmap, /api/decisions, /api/segments
  -> backend=local: ODIService -> Repository (pure derivation, no writes)

apps/studio SPA
  -> POST /api/approvals/{id}
  -> ApprovalRegistry -> resolves the paused turn's pending gate

apps/studio SPA
  -> POST /api/models
  -> probes.list_models -> OpenAI-compatible LLM (model ids)

apps/studio SPA
  -> /api/conversations*, /api/memory/observations*
  -> StudioMemory -> ~/.agentic-odi/studio.db   (the Studio's own thread and panel)

apps/studio SPA
  -> GET|PUT /api/brief, GET|POST /api/observations
  -> ODIService -> Repository (append-only event log; `BRIEF_SAVED`,
     `OBSERVATION_CREATED`)

apps/studio SPA
  -> POST /api/settings {api_key}
  -> StudioSettings -> <profile>/studio.json (0600)   (no LLM, no repository)
  -> SecretStore    -> <profile>/studio-secrets.json (0600)   (the key, write-only)
```

`<profile>` is the directory `config_dir()` resolves (`XDG_CONFIG_HOME` or
`~/.config`, then `agentic-odi`), the same one `profile_path` returns for every
other per-install file, so settings and the secret store are never split across
two directories.


`/api/models` is read-only discovery for the composer's picker. It answers the
SPA rather than the browser because the model server may only be reachable from
the sidecar's host and is not necessarily CORS-open. A refused connection is
returned as `error` beside an empty list, not as a 5xx: an unreachable model
server is a normal state the picker explains.

The Studio's own thread and memory panel are still its SQLite store, not the ODI
log: `/api/conversations*` and `/api/memory/observations*` read `studio.db`, and
moving that store onto the log is follow-up #81. The brief and the observations
written through `/api/observations` do live on the log, beside the canvas
events. Pointing `AGENTIC_ODI_STUDIO_DB` at a fresh file imports the default
`studio.db` into it once and renames the old file `studio.db.imported` rather
than deleting it. Storing or restoring a turn never touches the LLM.

Settings are the exception: the provider key is written to `studio-secrets.json` in
the install's profile directory instead of the event log, because a secret has no
place in an append-only stream that other readers can open. The non-secret
connection fields sit beside it in `studio.json`, and
`AGENTIC_ODI_STUDIO_SETTINGS` moves that file only — the secret store stays
in the profile directory. `GET /api/settings` answers with `has_api_key`
and a mask (`sk-…4f2a`), never the value, and a chat turn left without a key
gets the stored one substituted server-side.

#### Browser fallback

`apps/studio` calls the sidecar first. A transport failure — no answer, a
502/503/504 proxy response with no sidecar body, or the hosted Worker's
`sidecar_unavailable` code — falls through to the browser BFF. Reads, canvas
writes, and the chat stream all take that path, with one exception:
shared-artifact reads (`fetchSharedArtifact`) call the sidecar directly and do
not fall back, so shared links need the sidecar. A write drops `mcp_url` on the
way in, because IndexedDB has no server to address; when browser storage is
unavailable an in-memory store is used instead and captures last only for the
session. An application error the
sidecar actually returned (a 422, `mcp_unreachable`, a rejected key) is not a
transport failure and is shown as-is: falling back would hide the reason and
leave two copies of the truth.

Promotion is a write with the same seam. `promoteEvidence` goes through
`queuedWrite`: the sidecar's `/api/evidence/{id}/promote` answers when it is
reachable, and a browser-only Studio calls `LocalDataService.promoteEvidence`.
It reproduces `ODIService.promote_evidence` — a job takes its label from the
payload name, the evidence name, or the first non-blank line; an outcome is
scored from confidence-weighted inputs (`claimed` weighs half, `verified` all,
never below 1), linked back to the evidence row, and a quote promotes at most
once unless `force` asks for a second opportunity. The fixture generated from
core (`packages/core/tests/fixtures/promote-evidence.json`) pins that parity, and
`apps/studio/src/bff/data/promote.test.ts` replays it.

Because that fallback is a second production write path, it is checked against
the service rather than trusted. `tests/fixtures/local-path.json` is one ordered
scenario (create a job, score an outcome, add a step, attach evidence, update,
then delete outcome, step, and job). `apps/studio-api/tests/test_local_path_conformance.py`
replays it through `ODIService` and commits the canvas after each step to
`local-path.expected.json`; `apps/studio/src/bff/data/conformance.test.ts`
replays the same operations through `LocalDataService` over the in-memory store
and must land on the same canvas. Records are compared by name, not id, because
each side mints its own. The snapshot is generated with
`pytest --update-fixtures`, never typed by hand, and the delete steps pin the
cascade both paths share: research evidence is unlinked from a removed job,
step, or outcome, never destroyed, and never left pointing at a missing record.

### Schema migrations

A schema change is a new numbered migration, never an edit to an old one. Both
stores run the same ledger, `agentic_odi_core.migrations`: an ordered tuple of
`Migration(version, description, apply)` steps, `PRAGMA user_version` as the
record of what has run, and a runner that applies every step newer than the
stored version in one transaction and writes the new version in that same
transaction. A crash leaves the file at its previous version, not
half-migrated, and a database already at the target version is a no-op.
`odi.db` uses `migrations.MIGRATIONS`; `studio.db` uses
`studio.memory.STUDIO_MIGRATIONS`. `tests/scripts/test_migrations_registry.py`
fails when the current version is raised without a registered step, and
`packages/core/tests/test_migrations.py` opens a pre-change fixture and asserts
its rows survive.

A store written by a newer build is refused on open rather than migrated down:
`IntentStore` raises `SchemaVersionError` (a `StoreError`, so the HTTP mapping
keeps it at 500) naming the stored version, the version this build supports, and
`odi update`. The gate runs before the `journal_mode=WAL` pragma, because that
pragma rewrites the file header and a refusal must leave the file byte-for-byte
unchanged. `SchemaVersionError` is distinct from `StoreCorrupt` and
`MigrationError`, so a surface can say "upgrade this build" rather than "your
data is broken".

This replaced an older shape where each store compared `PRAGMA table_info`
against a column list on every open and ran `ALTER TABLE` for each missing one.
That could only express an additive column, and it left no record of what had
already run. Only additive steps live in the ledger today; the first destructive
migration (a backfill, a table rebuild, a dropped column) is its own change.

### Store open and close

Both SQLite files are gated the same way at open. `IntentStore` and
`StudioMemory` run a bounded `PRAGMA quick_check` (a budget of SQLite VM opcodes
spent through a progress handler) before anything else touches the file; a
damaged file raises `StoreCorrupt` instead of letting a bare
`sqlite3.DatabaseError` escape. The `Repository` protocol carries the result as
`integrity` and exposes `checkpoint(mode)`; `InMemoryRepository` answers `ok` and
no-ops.

The sidecar turns that failure into one structured `store_corrupt` body and
serves a boot failure page; `/health` reports `degraded` while `/health` and
`/api/diagnostics` stay reachable. A damaged file is never deleted or
overwritten.

On a clean stop, the app's lifespan shutdown checkpoints each store
(`wal_checkpoint(TRUNCATE)`) and closes it, so no `-wal` is left for the next
process to recover. Between stops, `AGENTIC_ODI_CHECKPOINT_SECONDS` (default
60, `0` disables) runs a passive checkpoint on a timer.

The SPA sends `mcp_url` with every data request for compatibility. In `local` mode the sidecar ignores it; in `mcp` mode it is required for canvas and mutations.

### Connectors

Connectors are the one path where data enters from outside the local store, and
it has two halves: a durable registry and a volatile ingest buffer.

```text
connectors add [--preset] / connectors catalog
  -> ConnectorRegistry
  -> connectors.json            (shared registry; `${VAR}` placeholders, no secrets)

connectors ingest [--dry-run]
  -> Connector.ingest()         (MCP client or REST call, bounded by a timeout)
  -> IngestBatch                (normalized catalog/resource/tool_result records)
  -> IngestSink                 (in-process, gone when the command exits)
  -> drafts_from_batch -> add_evidence -> Repository   (only when a link id is given)
```

The sink is a hand-off buffer, not storage: nothing survives the process, and
`--dry-run` stops before both the sink append and the evidence writes. Evidence
mapping is the only way connector data reaches the ODI repository, and it goes
through the same `ODIService.add_evidence` path as a hand-entered record.
`EvidenceDraft` is that path's transport shape, not a second domain model: it is
held equal to `Evidence` by `packages/connectors/tests/test_evidence_equivalence.py`,
which fails and names both files when either the fields or the `EvidenceItemType`
vocabulary moves on one side only.

## The Conversation

One turn is one SSE stream, and the SPA renders it as typed parts rather than a
string. Events, in the order they can appear:

| Event | Payload | Meaning |
|---|---|---|
| `status` | `phase` | `health_check`, `mcp_tools`, `model`, or `offline` |
| `conversation` | `id`, `title` | The thread this turn belongs to |
| `reasoning` | `text` | Model thinking, rendered in a disclosure, never persisted as prose |
| `delta` | `text` | Prose appended to the open text part |
| `tool` | `name`, `status`, `preview` | `start`, `ok`, `error`, or `declined` |
| `approval` | `id`, `tool_call_id`, `name`, `arguments`, `prompt` | A write is waiting for the person |
| `source` | `id`, `title`, `filename`, `mediaType`, `preview` | What the turn actually read |
| `ui` | `id`, `spec` | A validated generated surface |
| `score_plan` | the open plan | `prepare_score` opened questions the person must answer or skip |
| `score_gate` | `name`, `reason` | A scored write was refused for want of a resolved plan |
| `memory`, `connector`, `canvas_dirty` | — | Side effects the SPA applies without a refresh |
| `message` / `error` | `content` / `StudioError` | Exactly one terminal event |

Approval gates are process-local and single-user. `ApprovalRegistry` holds one
`asyncio` future per pending write; `POST /api/approvals/{id}` resolves it and
the same stream continues with the call or with a declined tool result. A
timeout (300 s), a cancelled turn, or sidecar shutdown closes the gate, so a
turn always terminates.

A score is a two-turn act. `prepare_score` opens a plan (three to five
questions, one about the workaround and what it costs) and streams it; the SPA
renders the open plan as a card in the thread, and the person answers or skips
with a reason at `POST /api/score-plans/{id}`. Only then may `add_outcome`
carry an `importance` or `satisfaction`: the tool loop reads one resolved plan
snapshot for that statement and job, refuses a scored write without one (and
opens a three-question fallback plan card when none is open), and attaches the
plan's basis as the `claim_check`, discarding any the model supplied. A scored `update_outcome` is refused too, since it cannot carry a
basis. A plan expires after 24 hours, after which the person is asked again.

The browser assistant enforces the same gate with no sidecar. Which tools need
consent is not a second list: `apps/studio/src/bff/chat/toolSpecs.generated.json`
is exported from `TOOL_SPECS` and `consent.ACTING_TOOLS` by
`scripts/export_tool_specs.py`, and `consent.ts` reads it. An acting call emits
the same `approval` frame, waits, and continues on its stream when
`bff.chat.resolveApproval(id, approved, reason)` answers.

The SPA owns the visible path; the sidecar owns the record. Turns persist with
`message_id` and `parent_id`, and the conversation stores `head_id`:

```text
GET   /api/conversations                       -> every thread, last touch first
GET   /api/conversations/latest                -> thread + turns (resume)
POST  /api/conversations                       -> start a thread
GET   /api/conversations/{id}/messages         -> ordered turns
GET   /api/conversations/{id}/tree             -> branch tree + head
PATCH /api/conversations/{id}                  -> rename, or record the visible head
GET   /api/score-plans/{id}                    -> one plan and its status
POST  /api/score-plans/{id} {answers|skip_reason} -> resolve a plan
DELETE /api/conversations/{id}                 -> drop the thread and its turns
```

A reload restores the exact thread: the same ids, the same parents, and the
same ordered `parts`, including every `ui` spec that was rendered. The SPA
re-validates a stored spec on read and degrades an unknown one to the
`unsupported` card instead of crashing, and a branch that was still running when
the tab died is restored as declined, not pending. The ODI log records the
same records as `CONVERSATION_CREATED`, `MESSAGE_APPENDED`,
`OBSERVATION_CREATED` and `BRIEF_SAVED` events.

A conversation written before ids existed has none, so the tree endpoint
synthesises a linear chain and old threads still open. `apps/studio` never
invents a branch the sidecar cannot reproduce.

### What the agent learned

`Observation` is the memory primitive: `text` (≤ 300 chars), a `category`, and a
`status` of `proposed`, `confirmed`, or `dismissed`, with provenance back to the
conversation and the message it came from. The `remember` tool can only write a
proposal — the agent never confirms its own memory — and a `memory` SSE frame
carries the whole observation so the panel updates without a refresh.

`StudioMemory.memory_context()` puts every confirmed fact into the prompt
beside at most ten proposals, so a dismissed one is gone from context in this
session and the next, while still being readable in the log for the person who
wants to see what was thrown away.

A delete removes the thread and its turns in one transaction, and an unknown
id answers 404 rather than a silent success. The SPA asks before it sends the
request and clears the stage when the thread it was reading is the one that
went.

## Read Paths

```text
ODIService.get_jobs / get_job_map / get_outcomes
  -> Repository read-through state
  -> Pydantic models
  -> JSON (CLI --json, MCP text payload, Studio canvas)
```

Desired outcomes come back ranked by opportunity score (highest first, unscored
last) unless a caller asks for insertion order. The Studio canvas falls back to
the demo seed only in `mcp` mode when MCP is unreachable or returns no jobs. `local` mode returns exactly what is in the local database, including an empty canvas.

An outcome's score history reads the same way in both modes. `fetchOutcomeHistory`
and `fetchOutcomeInterval` go through the Studio API's `withLocal` seam: the
sidecar answers when it is reachable, and a browser-only Studio falls back to the
local BFF. The local BFF keeps one `ScoreSnapshot` per accepted score change in
the `score_snapshots` IndexedDB store — `addOutcome` writes one, an
`updateOutcome` that moves importance or satisfaction writes one more carrying
its note, and a statement-only edit writes none — so a card can show how a score
moved and the reason recorded with it without a server. `fetchOutcomeInterval`
returns the no-band value locally: a browser records no survey band, and
inventing one would be a lie.

The catch-up inbox reads the same way. `fetchSignals`, `fetchUnreadSignalCount`,
`markSignalRead` and `dismissSignal` go through the same `withLocal`/`queuedWrite`
seam: the sidecar answers when it is reachable, and a browser-only Studio falls
back to the local BFF. `LocalSignalService` writes one row per fact into the
`signals` IndexedDB store at the moments `ODIService.record_signal` and
`_opportunity_crossing` do — a job added, an outcome re-scored, a score crossing
the underserved line, evidence ingested — reusing the sidecar's titles and
`isUnderserved`, so the same change reads the same in both modes. Dedupe is by
the same fact fingerprint, kept as a plain string because the local index cannot
hash asynchronously. Two sidecar policies do not travel: the daily attention
budget is a server setting, so `suppressed` is always false locally, and
`job_map_completed` stays sidecar-only because `StoredStep` carries no stage to
name.

The alternatives inventory reads the same way. `fetchAlternatives`,
`fetchOutcomeAlternatives`, `fetchExistingSolution` and `fetchAlternativeLinks`
go through `withLocal`; the writes (`addAlternative`, `linkAlternative`,
`unlinkAlternative`, `deleteAlternative`) go through `queuedWrite`. A
browser-only Studio stores them in the `alternatives` and `alternative_links`
IndexedDB stores and answers the three solution states with the same rule as
`services._solution_state`: only a link to a non-`nothing` alternative records a
solution. Deleting an outcome drops its links; deleting a job drops its
inventory and their links. The golden fixture
`packages/core/tests/fixtures/alternatives.json` is generated by
`scripts/export_domain_fixtures.py alternatives`, and
`apps/studio/src/bff/data/alternatives.test.ts` replays it step by step.

The sidecar's HTTP surface is described by one generated contract.
`apps/studio/openapi.json` is produced from the running FastAPI app by
`uv run python -m agentic_odi_studio_api.openapi --write`, and the SPA's
`src/api/schema.d.ts` is generated from it by `npm run gen:api-types`. Neither is
edited by hand: CI runs the `--check` form in the `docs` job (a required input to
`CI green`), so a route the app serves and the contract does not describe fails
the build. The SPA fallback (`/{full_path:path}`) is registered only when a built
Studio is on disk and is therefore left out of the generated file, so the same
checkout produces the same contract with or without `npm run build`.

The generated types are load-bearing, not decorative.
`apps/studio/src/api/contract.ts` asserts that the hand-written interfaces in
`apps/studio/src/types.ts` satisfy the server's declared models
(`Observation`, `Conversation`, `ConversationSummary`). A required field the
server renames or removes fails `npm run typecheck`, which the `studio` CI job
runs; `contract.ts` emits no JavaScript. The remaining gap is the 77 of 97 operations
that still answer with an open object (no `response_model`); the ceiling for
that count lives in `apps/studio-api/tests/test_openapi_contract.py` and may only
go down.

## Configuration

| Variable | Used by | Default |
|---|---|---|
| `AGENTIC_ODI_DB` | core SQLite repository | `~/.agentic-odi/odi.db` |
| `AGENTIC_ODI_WORKSPACE` | core SQLite repository — stamps every conversation, turn, observation, and brief | `local` |
| `AGENTIC_ODI_DEVICE_ID` | core SQLite repository — otherwise the id created once at `~/.agentic-odi/device_id` (`0600`) | that generated id |
| `AGENTIC_ODI_BACKEND` | CLI, Studio API | `local` |
| `AGENTIC_ODI_MCP_URL` | CLI, Studio defaults | `http://localhost:8000/mcp` |
| `AGENTIC_ODI_MCP_TIMEOUT` | CLI MCP client calls | `30` seconds |
| `AGENTIC_ODI_MCP_KEEPALIVE` | MCP session keepalive interval | `15` seconds (`0` disables) |
| `AGENTIC_ODI_STUDIO_DB` | Studio API memory | `~/.agentic-odi/studio.db` |
| `AGENTIC_ODI_BACKUP_DIR` | core recovery, boot failure message | `~/.agentic-odi/backups` |
| `AGENTIC_ODI_BACKUP_KEEP` | core recovery retention, applied after a verified backup | `14` |
| `AGENTIC_ODI_CHECKPOINT_SECONDS` | Studio API idle checkpoint interval | `60` seconds (`0` disables) |
| `AGENTIC_ODI_CONNECTORS_CONFIG` | connectors registry (CLI, Studio, MCP) | `~/.config/agentic-odi/connectors.json` |
| `AGENTIC_ODI_CONNECTOR_TIMEOUT` | connector health/ingest calls | `30` seconds |
| `AGENTIC_ODI_STUDIO_DIST` | Studio API, dev launcher | `apps/studio/dist` |
| `AGENTIC_ODI_REPO_ROOT` | Tauri shell | auto-detected |
| `AGENTIC_ODI_SPLASH` | Tauri shell | `on` (`off`/`0` skips the launch splash) |
| `AGENTIC_ODI_BASE_URL` | CLI chat, Studio chat | `http://localhost:8001/v1` |
| `AGENTIC_ODI_MODEL` | CLI chat, Studio chat | `local-tools-model` |
| `AGENTIC_ODI_API_KEY` | CLI chat, Studio chat | `local` |

## Endpoint reachability

A model endpoint configured on loopback or a private address (Ollama, LM Studio)
is only reachable from a page served from that same device. `endpointReachability`
in `apps/studio/src/lib/modelEndpoint.ts` compares the endpoint's host with the
page's origin (`window.location.hostname`):

- endpoint on a private host, page on the device → **reachable**
- endpoint on a private host, page hosted elsewhere → **device-only**: the hosted
  page cannot reach the person's machine, so `endpoint-model` is reported
  unavailable with the reason to use the desktop app or open the Studio on this
  device
- sidecar proxy and public hosts → **reachable** from either

The capability probe and the bar's model chip both read this, so a person is told
why a local model cannot be reached from this page instead of being shown a generic
offline state.

### One probe at a time, and a breaker for a dead endpoint (#536)

Every connection probe — the scheduled one and the person's "Check now" — runs
through one breaker in `apps/studio/src/state/probeBreaker.ts`. It holds two
guarantees:

- **Single flight.** A probe already on the wire is joined, never duplicated, so a
  slow failure cannot land after a fresher success and overwrite it.
- **A circuit breaker.** Three transport failures open it, and a probe then costs
  nothing until a half-open probe is allowed 60 s later; that probe closing the
  breaker on success or reopening it on failure. A refusal a retry cannot clear — a
  rejected key (401/403), a missing model — parks it as `degraded` instead of
  retrying forever as though the network were flaky.

While the breaker is open the bar shows a "Retrying in N min" countdown instead of
a spinner, because nothing is being probed. A person asking resets the breaker and
the cadence: the endpoint they just edited is not the one that kept failing.


## Trust Boundaries

Each process, the credentials it holds, and what crosses every wire are
documented in [Trust boundaries](trust-boundaries.md). The short version: the
SPA trusts only the sidecar; the sidecar reaches MCP and the LLM; MCP is an
unauthenticated local HTTP service and must not be exposed; the hosted Worker
tunnels the sidecar, not MCP; and the Tauri updater verifies signatures before
staging an update.

## The Failure Path

A failure is a first-class result, not an empty success. The path is the same
for the CLI, the sidecar, and the SPA.

```text
MCP tool result (text)
  -> agentic_odi_core.remote.parse_tool_result
  -> StudioError { code, message, detail, suggestion, retryable, request_id }
  -> sidecar: StudioHTTPError -> HTTP status + {"error": StudioError}
  -> SPA: StudioApiError -> FailurePanel (message, detail, suggestion, Retry)
```

- **One error body.** Every HTTP failure is `{"error": StudioError}`. The SPA
  also reads a legacy `{"detail": "..."}` body, so an older sidecar still
  produces a readable message. Write routes no longer wrap their result in
  `{"ok": true, "result": ...}`: a success is the object, a delete is
  `{"deleted": id}`.
- **Who produced the failure.** The hosted Worker builds its own failures from
  one factory, and that body carries `origin: "proxy"`. The SPA treats any
  body with that marker as transport — it falls back to the local BFF, the
  same as a dropped connection — while a sidecar's own structured 502 stays an
  application error the person can read. A static host that answers an `/api`
  route with the SPA shell (`200 text/html`) is transport too, so the SPA
  rejects a non-JSON payload before trusting it as an answer.
- **The same envelope over MCP.** A failing tool returns
  `{"error": StudioError, "message": "Error: …"}` as its text: the code,
  retryability, detail, suggestion, and request id travel as data, and the
  sentence stays for a client that only reads prose. `parse_tool_result` tries
  that JSON first and falls back to the prose forms, so a server predating the
  envelope is still understood.
- **One terminal chat event.** Every `/api/chat` stream ends with exactly one
  `message` or one `error`. A recoverable tool error stays a tool result the
  model can read, but it is reported as `status: "error"` and counted. A fatal
  failure ends the stream with `event: error` carrying the `StudioError`.
- **Request ids.** The sidecar accepts or mints `X-Request-ID`, echoes it on
  the response, and puts it on every SSE frame. The MCP server's own log line
  and the `Execution` record (#82) do not carry it yet, and authentication
  (#90) is out of scope.
- **The canvas is a union.** `CanvasState` is `loading | ready | empty |
  error`. An empty canvas is an invitation; a failed canvas is a failure panel
  with Retry. The two never look the same.
- **The saved copy is drawn, not hidden.** A canvas read from the browser cache
  is initial state with `kind: "loading"`, so the boards draw it and caption it
  "Saved …" from the cache's `generated_at` instead of covering it with a
  skeleton. The skeleton is kept only for a genuinely empty store, and the
  caption claims no freshness the timestamp does not support. `canvasCached`
  tells a board whether the data on screen came from the cache. `EvidenceStream`
  follows both halves of that rule: it puts the same caption over rows that
  survived a reload, and it reserves "No evidence captured yet" for a canvas
  that really answered with nothing — while loading it shows a status line and a
  card ghost, and on failure the `FailurePanel` with Retry wired to
  `refreshCanvas`, over the retained rows when there are some and in their place
  when there are none. Evidence empties independently of the workspace, so the
  lens reads `canvasState.kind` itself rather than trusting the canvas-wide
  `empty`, which can announce "nothing here" about a canvas full of jobs.
- **The turn log is safe.** One JSON line per turn carries the request id, the
  model, the round and tool counts, the error count, the duration, and the
  outcome. Sensitive keys are dropped rather than redacted, so no token, key,
  or customer quote can reach the log.
- **Two layers of error shaping.** The sidecar (and the Worker that proxies it)
  return the server-shaped `StudioError` over HTTP, so the SPA reads it whole.
  When the sidecar never answers at all — a network failure in the browser — the
  SPA classifies the failure client-side (`TypeError` → `mcp_unreachable`) and
  surfaces the same `sidecar-down` banner strip plus a non-retryable in-thread
  notice, instead of a generic "something went wrong". The strip is reserved for
  the loss of a sidecar this session was using; a studio that never had one
  announces nothing.
- **CLI hints.** `BackendError(message, suggestion)` is rendered as `Error: …` on
  stderr with a trailing `Hint: …` line, so a `BackendError("could not reach MCP
  server …")` tells the user exactly what to start.
- **Hosted proxied path.** The free Cloudflare Worker forwards `/api/*` to
  `SIDECAR_URL`; a missing/unreachable sidecar is reported to the browser as
  `{"error": mcp_unreachable}` with a suggestion to start the sidecar and with
  `X-Request-ID` echoed for support. It is logged on the Worker but never leaks
  internals.

