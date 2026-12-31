---
title: Architecture
blurb: The workspace, the data flow, and the testing strategy.
nav_group: Build
nav_order: 4
slug: architecture
---

# Repository Architecture

Agentic ODI is a uv workspace with a single root `pyproject.toml` for shared tooling. Python distributions are imported by their stable `agentic_odi_*` package names; directory layout does not leak into imports.

## The system at a glance

Every process, the state it may reach, and the boundary that leaves the machine.
The reach table behind it is [Trust boundaries](trust-boundaries.md); the arrows
between workspace packages are the next section.

```mermaid
flowchart LR
    subgraph machine["The user's machine"]
        CLI["CLI: agentic-odi"]
        SPA["Studio SPA: browser or Tauri webview"]
        BFF["Studio BFF: local IndexedDB (primary data path)"]
        SHELL["Tauri shell: spawns the sidecar, self-updates"]
        MCP["MCP server — :8000/mcp, loopback, unauthenticated"]
        SIDECAR["Studio API sidecar — 127.0.0.1:8100, loopback, unauthenticated"]
        ODI[("odi.db — event log + snapshots")]
        MEM[("studio.db — conversations, PM memory")]
        CFG[("~/.config/agentic-odi — LLM profile, connectors.json")]

        CLI -->|local backend| ODI
        CLI -->|"--backend mcp"| MCP
        CLI --> CFG
        MCP --> ODI
        SPA -->|"local BFF (primary)"| BFF
        SPA -.->|"optional, when reachable"| SIDECAR
        SHELL -.->|launches| SIDECAR
        SHELL -.->|loads| SPA
        SIDECAR --> ODI
        SIDECAR --> MEM
        SIDECAR -->|"backend=mcp"| MCP
        SIDECAR --> CFG
    end

    subgraph outside["Crosses the trust boundary"]
        LLM["OpenAI-compatible LLM"]
        CONN["Connector endpoints: Notion, PostHog, Linear, GitHub, Exg"]
        WORKER["Cloudflare Worker — static assets + /api/* tunnel"]
        RELEASES["GitHub Releases — signed update artifacts"]
    end

    SIDECAR -->|chat completions| LLM
    CLI -->|chat completions| LLM
    SIDECAR -->|health, ingest| CONN
    MCP -->|as an MCP client| CONN
    WORKER -->|"forwards /api/* and Authorization, never authenticates"| SIDECAR
    SPA -.->|hosted path| WORKER
    SHELL -.->|verifies signature before staging| RELEASES
```

## Layout

```text
apps/
  cli/            agentic_odi_cli         Typer CLI: local SQLite or remote MCP
  mcp-server/     agentic_odi_mcp_server  FastMCP server over HTTP
  studio-api/     agentic_odi_studio_api  FastAPI sidecar for the Studio SPA
  studio/         React + TypeScript + Vite SPA and Tauri 2 shell
                   e2e/         Browser-level Playwright suite
packages/
  core/           agentic_odi_core        Domain, services, repositories, contract
  connectors/     agentic_odi_connectors  MCP client connectors and catalog
infra/cloudflare/ Worker script; wrangler.jsonc lives at the repo root
scripts/          Dev launcher, binary build, installer checks
tests/            Cross-package contract and launcher tests only
docs/             Architecture, reference material, Superpowers artifacts
packaging/        PyInstaller spec for the CLI binary
```

## Dependency Direction

An arrow points from the importer to the imported.

```mermaid
graph BT
    agentic_odi_core["packages/core — domain, ODIService, repositories, contract"]
    agentic_odi_connectors["packages/connectors — MCP and REST connectors, catalog, ingest sink"]

    agentic_odi_mcp_server["apps/mcp-server — FastMCP on :8000/mcp"]
    agentic_odi_studio_api["apps/studio-api — Studio sidecar on 127.0.0.1:8100"]
    agentic_odi_cli["apps/cli — Typer CLI, local or MCP backend"]

    agentic_odi_mcp_server --> agentic_odi_core
    agentic_odi_mcp_server --> agentic_odi_connectors
    agentic_odi_studio_api --> agentic_odi_core
    agentic_odi_studio_api --> agentic_odi_connectors
    agentic_odi_cli --> agentic_odi_core
    agentic_odi_cli --> agentic_odi_connectors
    %% agentic_odi_studio (SPA) -.->|optional runtime| agentic_odi_studio_api
```

The Studio SPA (browser or Tauri webview) uses its local IndexedDB BFF as the
primary data path for reads and writes. The sidecar (`agentic_odi_studio_api`)
is optional at runtime: the SPA opens and functions with the sidecar process
completely absent. The sidecar is consulted only for elevation capabilities —
LLM proxy, connector ingestion, MCP passthrough, desktop shell integration, and
update checks. This optional runtime dependency is not a compile-time import and
is not represented as a solid arrow in the diagram above.

This picture is a contract, not an illustration. `tests/test_architecture.py`
reads the arrows above and asserts they equal both the `[project] dependencies`
each member declares and the imports the source actually contains, in both
directions. Add a workspace dependency without drawing it, draw one that nothing
imports, or import a package you never declared, and the suite names the edge and
the file to edit. Node ids are import package names; the distribution name is the
same with underscores replaced by hyphens.

To see the boundary move rather than sit still, read the picture's history:
`git log -p -- docs/architecture/README.md`. Every arrow that moved for a reason
has an [ADR](adr/README.md) saying why, which is why the diagram lives in this
file instead of a generated image — a change to a picture has to be reviewable as
a change.

- `packages/core` depends on no other workspace package.
- `packages/connectors` also depends on no workspace package: it defines its own
  `EvidenceDraft` rather than importing `core`'s `Evidence`. Whether that
  separation is deliberate is an open question, recorded in
  [the architecture critique](architecture-critique-2026-10-31.md).
- Every runnable app may depend on `core`; none of them imports another app.
- The React SPA only talks to `apps/studio-api` over `/api`; it never calls MCP or the LLM directly.
- The SPA's conversation runtime is assistant-ui, bound to the Studio's own
  store in `apps/studio/src/assistant/`. That directory
  is the whole bridge: `convert.ts` maps the two message models in both
  directions, `StudioRuntime.tsx` wires the runtime callbacks, and
  `attachments.ts` extracts files in the browser. The library is presentation
  only — it holds no product state and makes no network calls of its own.

## Inside `packages/core`

`packages/core` is one distribution that holds four groups. It is large, and the
temptation it creates is to split it. [ADR 0005](adr/0005-core-layers-and-the-contract-split.md)
records why that is the wrong move today and what would make it the right one.
What is worth doing now is naming the groups, so "edit core" means "edit the
persistence group, which may not call the service door":

| Group | Modules | Rule |
|---|---|---|
| **domain** | `models.py`, `evaluation.py`, `autocomplete.py`, `mapping.py`, `corpus.py`, `briefing.py`, `transcript.py`, `extraction.py`, `similarity.py`, `schedule.py`, `traceability.py`, `freshness.py`, `job_statements.py` | The vocabulary: what a job, an outcome, a segment, a score *is*. `autocomplete.py` predicts the next ODI sentence from the journey stage and the stored names, with no model call, so the Studio and CLI ghost text share one rule engine. `briefing.py` turns a finished scheduled run into one frozen record of what changed and what needs a decision, never inventing a line. `freshness.py` says whether a derived verdict was computed from the store's current revision, so a stale one never reads as today's answer. `job_statements.py` holds the Job-to-be-Done statement format and the deterministic massage from conversational input to a stored job name, mirrored in the Studio and pinned by one shared fixture. `extraction.py` proposes outcome candidates from one quote through a swappable extractor, and `similarity.py` is the normaliser both sides of that comparison use. `traceability.py` reads the links an outcome carries and reports the three failures — orphans, unfunded objectives, drift. May import domain and `errors.py`; must not import persistence, methodology, or the rest of contract. |
| **persistence** | `repository.py`, `sqlite_repository.py`, `intent_store.py`, `events.py`, `funnel.py`, `factory.py`, `integrity.py`, `recovery.py`, `migrations.py`, `paths.py`, `query.py`, `theme_tree.py`, `sidecar_token.py` | Stores what the other groups decide, and keeps the file it stores in readable — `integrity.py` gates a boot on a damaged store, `recovery.py` names the backup to restore, `migrations.py` is the numbered schema ledger both SQLite files run, `funnel.py` appends the five onboarding counters to the same log and reads them back, `paths.py` is the one place the two database files are resolved, so the CLI, the Studio sidecar, and the recovery helpers all agree on where they live. `query.py` answers which outcomes match a filter and `theme_tree.py` how many a branch of the theme tree holds, both walking ids the store already has rather than a copy of its own. May import domain and `errors.py`; **must not import methodology** — the one rule a test enforces (`test_persistence_imports_no_methodology` in `tests/test_architecture.py`). |
| **methodology** | `services.py`, `segmentation.py`, `strategy.py`, `router.py`, `providers.py`, `messages.py`, `steve_jobs.py`, `brief.py`, `memo.py`, `compare.py`, `decision_review.py`, `history.py`, `roadmap.py`, `segment_profile.py`, `outcome_import.py` | The ODI stages and the LLM path. `services.py` owns the service door every caller enters through; `outcome_import.py` reads a spreadsheet and walks that door one row at a time, so it owns no store and no second set of rules. May import domain, persistence, and contract. |
| **contract** | `contract.py`, `errors.py`, `remote.py`, `schema.py`, `connection.py`, `consent.py`, `logging.py`, `settings.py` | The MCP wire protocol, enforced against the live registry by `tests/contract/test_mcp_contract.py`. May be imported by anything; imports no persistence and no methodology. `logging.py` is the one logging configuration every entrypoint calls; it is here because anything may import it and it imports nothing from the package. `settings.py` declares every `AGENTIC_ODI_*` variable once, as a field with an alias, and fails fast on a value it cannot parse; `docs/reference/configuration.md` is its register. |

`errors.py` is the exception hierarchy the whole package raises, so it is the one
module any group may import.

`packages/core` ships one optional extra, `xlsx`, and it buys exactly one thing: the workbook
reader in `outcome_import.py`. `openpyxl` is imported inside `read_xlsx_rows` and nowhere else in
the distribution, because a module-level import would make `agentic_odi_core` unimportable without
a spreadsheet library — and no gate would notice, since the architecture test reads only each
member's `[project] dependencies` block, where an extra is invisible.

Two things this does not claim. It is not a package boundary — all four groups
share the `agentic_odi_core` namespace, and moving a file is out of scope for the
decision it documents. And only one row is machine-checked: the
`grimp`-based graph above reads edges *between* workspace distributions, so an
intra-core import like `sqlite_repository` reaching into `services` is invisible
to it. That is why the persistence rule is an AST check in the same file, and why
`test_every_core_module_is_in_exactly_one_group` exists — it fails when a new
module belongs to no group, which is how the table above would rot.

## Persistence

- `SQLiteRepository` is the production default for the CLI, MCP server, and Studio API.
- The default database is `~/.agentic-odi/odi.db`, overridable with `AGENTIC_ODI_DB`.
- The Studio's own thread and memory panel live in `~/.agentic-odi/studio.db`,
  overridable with `AGENTIC_ODI_STUDIO_DB`. Pointing that variable at a fresh
  file imports the default `studio.db` into it once and renames the old file
  `studio.db.imported` rather than deleting it.
- The brief and the observations written through `/api/observations` are events
  on the ODI log (`BRIEF_SAVED`, `OBSERVATION_CREATED`), so they replay with the
  rest of the domain instead of living beside it.
- The provider key is the one thing the sidecar keeps out of the event log: it
  lives in `studio-secrets.json` in the install's profile directory
  (`config_dir()`, `0600`), beside the non-secret connection fields in
  `studio.json` (also `0600`, moved by `AGENTIC_ODI_STUDIO_SETTINGS`), and the
  SPA only ever receives a mask.
- `profile.py` reuses `paths.config_dir()`, so `~/.config/agentic-odi` is the
  only config directory: the CLI's `baseline.json` and `llm_profile.json`, the
  connectors catalog, and the Studio token all share it.
- Every event carries a `workspace_id` (`AGENTIC_ODI_WORKSPACE`, default `local`)
  and threads carry a real `device_id`, created once at `~/.agentic-odi/device_id`
  or set with `AGENTIC_ODI_DEVICE_ID`. Sync is deliberately not implemented; the
  data is only made durable and portable in format.
- `build_repository()` chooses SQLite by default and `InMemoryRepository` when `AGENTIC_ODI_DB=:memory:`, which is what tests use.
- `profile.py` reuses `paths.config_dir()`, which delegates to
  `agentic_odi_core.settings.config_dir`: `$XDG_CONFIG_HOME/agentic-odi` when
  set, otherwise `~/.config/agentic-odi` (or `%APPDATA%\agentic-odi` on
  Windows), is the only config directory. On the first CLI profile read, a
  `baseline.json` or `llm_profile.json` left in the older `~/agentic-odi` is
  moved there once; a file already at the destination is never overwritten.
- The CLI selects its backend with `--backend local|mcp` or `AGENTIC_ODI_BACKEND`.
- The Studio API selects `local` (direct service calls) or `mcp` (passthrough) with `AGENTIC_ODI_BACKEND` or `create_app(backend=...)`.
- The Studio keeps the last focused subject in `localStorage` under
  `studio.session` (`job_id`, `step_id`, `outcome_id`), so a reload reopens the
  same job, step, or outcome. This is browser state, not sidecar state: there is
  no server session and nothing is shared between browsers. Evidence has no
  session slot, so focusing evidence leaves the stored context untouched.

## MCP Contract

`packages/core/src/agentic_odi_core/contract.py` owns `ToolName`, `ToolSpec`, `TOOL_SPECS`, and `TOOL_NAMES`. The live FastMCP registry is asserted against it by `tests/contract/test_mcp_contract.py`; the CLI's local handlers are checked by `tests/contract/test_cli_contract.py`. The MCP server also validates the contract against its live registry at startup and exits before serving if any tool is missing or misdeclared.

## Entry Points

| Command | Module |
|---|---|
| `agentic-odi` | `agentic_odi_cli.cli:app` |
| `agentic-odi-server` / `agentic-odi-mcp-server` | `agentic_odi_mcp_server.mcp_server:main` |
| `agentic-odi-studio-api` | `agentic_odi_studio_api.main:main` |
| `uv run python scripts/dev.py` | Dev launcher (MCP + Studio API) |

## Pull Request Guardrails

`.github/workflows/pr-guardrails.yml` runs three gates on the cumulative
`base...HEAD` diff, so a tree-replacement commit buried in the middle of a
branch is still visible:

- **diff-shape** (blocking): refuses to delete a file that exists on the base
  branch unless it is listed in `.github/pr-guardrails/deletion-allowlist.yml`;
  refuses a diff that deletes more than `max_deletions` lines or changes more
  than `max_changed_files` files, excluding regenerated files. Thresholds live
  in `.github/pr-guardrails/config.yml`. A replacement the issue itself calls
  for - code that must go, rather than a revert - is approved by name in
  `.github/pr-guardrails/diff-budget-exceptions.yml`: an entry binds one head
  branch to a larger ceiling and names the issue and the reason, so the default
  stays deny for every other pull request and the raised budget is visible in
  the check annotations.
- **body-truth** (warns; the fenced JSON diff summary blocks): compares
  natural-language file/test claims and the machine-readable block against the
  real diff.
- **fabrication** (warns): flags new `TODO`/`FIXME`/`NotImplementedError`/stubs,
  unconditional `is_available`, hardcoded measurements, and "mock" returns.

The logic lives in `scripts/pr_guards.py`; the YAML only gathers the diff.
Unit tests are in `tests/scripts/test_pr_guards.py`.

Repository rulesets `main-requires-ci-green` (id `25356329`) and `protect-main`
(id `25656413`) both target `~DEFAULT_BRANCH`, are `active`, and set
`current_user_can_bypass: never`. The first requires the `CI green` and
`PR guardrails` status checks with `strict_required_status_checks_policy: true`
and the merge queue enabled; the second adds `deletion`,
`non_fast_forward`, and `pull_request` with `required_approving_review_count: 0`
and `require_extra_approval_for_unattributed_changes: true`. A ruleset cannot
require a label, so `ai-merge-safe` is a gate of the merge path, not of
`main`: `scripts/pr_ai_authorize.py` refuses `ai-merge-authorized` without it.
The guardrail threshold is `max_behind: 10` in `.github/pr-guardrails/config.yml`.
Rulesets are repository settings, not files; change them with `gh api` and record
the decision in
[ADR 0012](adr/0012-require-current-branches-and-queue-merges.md). The names
these documents claim are checked against the workflow job names by
`tests/test_adr_index.py`.

## Documents

Start here, then take the one that answers your question.

| Document | One line |
|---|---|
| [ODI contract](odi-contract.md) | The methodology rules — format, score, stages — and where each is enforced. |
| [Data flow](data-flow.md) | How a write and a read travel from the CLI, MCP, and Studio to storage and back. |
| [The signal inbox](notifications.md) | The operational surface of signals: kinds, dedupe, budget, and how each client reads them. |
| [Signals](signals.md) | The design behind signals: why they are events, what they must describe, and what they do not do. |
| [The onboarding funnel](funnel.md) | The five local counters that say how far a first session got, why they ride the event log, and what they refuse to claim. |
| [Evidence mapping](evidence-mapping.md) | How a connector record becomes an evidence draft, and how evidence is promoted. |
| [Consent and approvals](consent.md) | What the conversational agent must ask before it writes, and what is not covered. |
| [Trust boundaries](trust-boundaries.md) | What each process may reach, where credentials live, and what crosses the wire. |
| [The generative UI protocol](ui-protocol.md) | The closed catalog, validation on both ends, limits, and the action model. |
| [Studio banners](banners.md) | The Studio's unified notice system. |
| [Reuse first](reuse.md) | The ladder an agent walks before writing new code, its bounds, and the ledger a copy-in must appear in. |
| [Vendor alley](vendor.md) | What may be copied into `src/vendor`, and how the boundary is enforced. |
| [assistant-ui guidelines](assistant-ui-guidelines.md) | How assistant-ui primitives, external-store adapters, and registry Elements are adapted into the Studio. |
| [Testing](testing.md) | Test layout, commands, and what each suite is responsible for. |
| [Agent assignment](../agents.md) | Which agents can take an issue, how a claim is recorded, and what expires. |
| [Decisions (ADRs)](adr/README.md) | Why the architecture looks the way it does. |

## Related

- [Data flow](data-flow.md)
- [Studio banners](banners.md)
- [Testing](testing.md)
- [Decisions (ADRs)](adr/README.md) — why the architecture looks the way it does
- [Architecture critique, 2026-10-31](architecture-critique-2026-10-31.md)
  — an outside read of the whole system: what is sound, what is at risk, and what
  each finding costs to fix

## What this does not do

This index describes the repository's architecture, not a deployment guide, an
API reference, or a tutorial. It does not cover per-change working plans or
ephemeral specs — those stay local under `.superpowers/` (see [ADR 0013](adr/0013-ephemeral-specs-stay-out-of-git.md)),
with durable context recorded in pull request descriptions, issues, and ADRs —
and it does not promise capabilities that are still open issues; each document
links its own gaps.
