<div align="center">

<img src="brand/assets/odi-mascot-256.png" alt="Odi the Otter" width="150" />

# Agentic ODI

[![CI](https://github.com/alehar9320/agentic-odi/actions/workflows/ci.yml/badge.svg)](https://github.com/alehar9320/agentic-odi/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/alehar9320/agentic-odi/branch/main/graph/badge.svg)](https://codecov.io/gh/alehar9320/agentic-odi)
[![Python](https://img.shields.io/badge/python-3.10%2B-blue.svg)](https://www.python.org/downloads/)
[![uv](https://img.shields.io/badge/uv-managed-green)](https://docs.astral.sh/uv/)
[![Ruff](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/astral-sh/ruff/main/assets/badge/v2.json)](https://github.com/astral-sh/ruff)
[![FastMCP](https://img.shields.io/badge/FastMCP-powered-orange)](https://github.com/jlowin/fastmcp)
[![pytest](https://img.shields.io/badge/tests-pytest-blue)](https://pytest.org)
[![MCP](https://img.shields.io/badge/Model%20Context%20Protocol-enabled-8A2BE2)](https://modelcontextprotocol.io)
[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=000000)](https://buymeacoffee.com/signup)

**Your roadmap is a guess. This makes it evidence.**

An **MCP server** that hands your agents verified customer outcomes — the jobs,
desired outcomes, and opportunity scores that rank them.

[![Open the Living Studio](https://img.shields.io/badge/Open%20the%20Living%20Studio-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://agentic-odi.alehar.workers.dev/)
[![Run it locally](https://img.shields.io/badge/Run%20it%20locally-1e293b?style=for-the-badge&logo=gnubash&logoColor=white)](#install)

[![Download Linux](https://img.shields.io/badge/Download-Linux-blue?style=for-the-badge&logo=linux&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.15.0_linux_x86_64.tar.gz)
[![Download macOS Apple Silicon](https://img.shields.io/badge/Download-macOS%20Apple%20Silicon-blue?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.15.0_macos_arm64.tar.gz)
[![Download macOS Intel](https://img.shields.io/badge/Download-macOS%20Intel-blue?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.15.0_macos_x86_64.tar.gz)
[![Download Windows](https://img.shields.io/badge/Download-Windows-blue?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.15.0_windows_x86_64.zip)

</div>

![Agentic ODI — The Living Studio](docs/assets/studio-hero.png)

## Features

| Feature | Learn more |
| --- | --- |
| **A brain for customer needs** — Jobs, desired outcomes, evidence, and opportunity scores in one store, queryable by any MCP client. | [Docs →](docs/studio.md) |
| **The other half of ODI** — Stage 5 clusters scored outcomes into segments; Stage 6 recommends the one innovation path those segments support, with every path rejected and why. | [Docs →](docs/roadmap.md) |
| **A conversation, not a form** — The Living Studio opens on one question and answers back as a brief you can edit line by line. | [Docs →](docs/studio.md) |
| **Evidence over opinions** — Every claim in the Studio traces to evidence; when nothing can answer, it says so plainly. | [Docs →](docs/studio.md) |
| **Local-first and MCP-native** — Works in your browser, runs locally with the sidecar, and exposes jobs/outcomes to any MCP client. | [Docs →](docs/connectors.md) |

## Also in the box

- **CLI** — Interactive chat, full entity CRUD, schema and connectors over local or remote data.
- **Living Studio SPA + Tauri desktop** — Built on assistant-ui, keyboard- and screen-reader-operable, with auto-updates.
- **FastMCP server** — Jobs, Steps, Desired Outcomes, Customer Outcomes, Evidence, Segments, Strategy and traceability tools.
- **Connectors** — Pluggable MCP and REST connectors with presets for ingest.
- **Hosted sample** — [Open the sample workspace](https://alehar9320.github.io/agentic-odi/sample/) to see the outputs first.

## Supported platforms

![Linux](https://img.shields.io/badge/Linux-supported-blue?logo=linux&logoColor=white)
![macOS](https://img.shields.io/badge/macOS-supported-black?logo=apple&logoColor=white)
![Windows](https://img.shields.io/badge/Windows-supported-0078D6?logo=windows&logoColor=white)

## Install

### One-line install (Linux, macOS)

```bash
curl -fsSL https://github.com/alehar9320/agentic-odi/releases/latest/download/install.sh | sh
```

### Windows (PowerShell)

```powershell
iex (Invoke-WebRequest -Uri https://github.com/alehar9320/agentic-odi/releases/latest/download/install.ps1 -UseBasicParsing)
```

### Direct download

[![Download Linux](https://img.shields.io/badge/Download-Linux-blue?style=for-the-badge&logo=linux&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.15.0_linux_x86_64.tar.gz)
[![Download macOS Apple Silicon](https://img.shields.io/badge/Download-macOS%20Apple%20Silicon-blue?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.15.0_macos_arm64.tar.gz)
[![Download macOS Intel](https://img.shields.io/badge/Download-macOS%20Intel-blue?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.15.0_macos_x86_64.tar.gz)
[![Download Windows](https://img.shields.io/badge/Download-Windows-blue?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.15.0_windows_x86_64.zip)

Both installers verify the download against `checksums.txt`; every
[release](https://github.com/alehar9320/agentic-odi/releases/latest) also carries
per-platform archives with SHA-256 checksums for a manual download. See
[Installation](docs/installation.md) for the install layout and updater.

**Try it now — nothing to install.** The Studio opens in your browser and works
from the first minute: the canvas, the thread, and the assistant all run on your
device. Add the local sidecar below for live MCP data and your own model. Want to
see what it produces first? [Open the sample
workspace](https://alehar9320.github.io/agentic-odi/sample/) — a read-only job,
its scored outcomes, and the evidence behind them, generated from a committed
fixture and labelled a sample on every row.

## Community

- [Documentation](docs/)
- [Open an issue](https://github.com/alehar9320/agentic-odi/issues)
- [Buy me a coffee](https://buymeacoffee.com/signup)

## Developing

Open a pull request against the **default** tier in
[`.agents/workflows/test.md`](.agents/workflows/test.md) — that is the bar.

```bash
uv run ruff check . && uv run ruff format --check .
uv run mypy apps packages && uv run pytest
uv run python scripts/doc_check.py   # documented commands, paths, routes, env vars, and the assistant-ui ledger hold up
```

See [Development](docs/development.md) for the frontend checks, the coverage
map, and how every pull request is automatically risk-classified.
The browser-level Studio suite runs in its own non-blocking CI job; set the
repository variable `AGENTIC_ODI_E2E` to `false` to skip it.

## How it works

Outcome-Driven Innovation asks customers two numbers per outcome — how much it
**matters** and how **satisfied** they are today. The gap is where products win
or die:

```text
Opportunity Score = Importance + max(Importance − Satisfaction, 0)
```

Score **> 10** → underserved, innovate. **= 10** → served, maintain.
**< 10** → overserved, disrupt. ODI reports an **86% innovation success rate**
(as reported in the [Strategyn](https://strategyn.com/outcome-driven-innovation/) literature).

When an outcome comes from a single evidence record, that record's confidence
weights the two inputs **before** the formula runs — `verified` counts in full,
`claimed` counts at half — so a score built on a claimed quote cannot outrank one
built on verified interviews. The formula above is unchanged; the stored inputs
are the weighted ones, so the score always matches them.

A score says *which outcome* to chase; the job map says *who* is underserved.
Stage 5 clusters a job's scored outcomes by the step they attach to, and Stage 6
recommends one of three paths — differentiated for an underserved segment,
disruptive for an overserved one, new-market for outcomes that map to no job in
the store — recording the two it rejected. An outcome that joins no cluster is
reported as unclustered, never inflated into a market.

**See the loop in ninety seconds.** The
[ninety-second tour](docs/tour/README.md) walks quote → candidate → outcome →
brief on a labelled sample workspace, with a generated transcript and a
committed terminal cast:

```bash
odi demo load                        # a labelled sample you can explore
odi summary demo-job-1 --top 3       # the landscape
```

## Connect your agent

The server speaks the Model Context Protocol. Any MCP client can reach it:

```json
{
  "mcpServers": {
    "agentic-odi": { "url": "http://localhost:8000/mcp" }
  }
}
```

Register MCP or REST connectors (Notion, PostHog, Exa, Linear, GitHub, Composio) on the
Studio's **Customize** page — installed connectors first, then a trusted vendor
marketplace, then conversationally, or via `agentic-odi connectors add <preset>`.
A listing that needs a token names the environment variable to set; no credential
is stored in the app. MCP servers install today; A2A agents are marked "coming
soon". See [External Connectors](docs/connectors.md).

## Documentation

<!-- BEGIN GENERATED: docs -->
| Guide | Contents |
|---|---|
| [Installation](docs/installation.md) | Binaries, the installer, and updates. |
| [The Living Studio](docs/living-studio.md) | The chat-first interface, its first run, and the desktop app. |
| [Local LLM Backend](docs/local-llm.md) | Running a local OpenAI-compatible model with tool calling. |
| [The Method, Stage by Stage](docs/method.md) | The eight job-map stages as a practitioner works them. |
| [CLI Reference](docs/cli.md) | Backends, chat, entities, and scoring. |
| [Connectors](docs/connectors.md) | The registry, the presets, and the protocol. |
| [Architecture](docs/architecture/README.md) | The workspace, the data flow, and the testing strategy. |
| [Test map](docs/reference/test-map.md) | Every test file and the one line it says about itself. |
| [Observability](docs/architecture/observability.md) | What a turn cost, which tool was slow, and the one logging setup. |
| [Interviews](docs/interviews.md) | Quote to candidate to outcome: propose, review, and accept. |
| [Scoring](docs/scoring.md) | The opportunity score, its basis, bands, and the landscape. |
| [Decisions](docs/decision.md) | Brief to decision to bet to measure, and the honest empty states. |
| [Integrate an Agent](docs/integration.md) | Connect an external agent over MCP: connect, read, write under consent, and errors. |
| [The ODI Spine](docs/architecture/spine.md) | Quote to candidate to outcome to score to brief to decision to bet to measure. |
| [Deployment](docs/deployment.md) | The project site, the hosted server, and the Worker. |
| [Development](docs/development.md) | Lint, types, frontend checks, and the coverage map. |
| [The assistant-ui ledger](docs/assistant-ui-ledger.md) | Every assistant-ui capability, and the one honest state it is in. |
| [Agent Assignment](docs/agents.md) | Which agents take issues, how to claim one, and when a claim expires. |
| [Roadmap](docs/roadmap.md) | Where to see what shipped, what is in review, and what is queued. |
| [Superpowers](docs/superpowers.md) | Pi, OpenCode, and Freebuff integration. |
| [Configuration](docs/reference/configuration.md) | Every environment variable, its default, and the form it accepts. |
<!-- END GENERATED: docs -->

Every guide is also published on the
[project site](https://alehar9320.github.io/agentic-odi/docs/), rendered from
these files. The site adds a quick start, a generated MCP tool reference, the
connector catalog, and client-side search over every page (`Ctrl`/`Cmd`+`K`).

## Code Overview

A [uv workspace](https://docs.astral.sh/uv/concepts/projects/workspaces/) with
shared tooling at the root. Packages live in `packages/`, runnable services in
`apps/`, and deployment assets in `infra/`. The
[architecture index](docs/architecture/README.md) explains how the pieces fit
together and where each contract is enforced; its Dependency Direction diagram
is a contract of its own — `tests/test_architecture.py` checks the drawn arrows
against the declared dependencies and the real imports, so the picture cannot
drift from the workspace. The distributions are:

<!-- BEGIN GENERATED: packages -->
| Path | Distribution | Description |
|---|---|---|
| **`packages/connectors/`** | `agentic-odi-connectors` | External system connectors for Agentic ODI, including an MCP client ingest connector, REST item previews, and delivery write-back to Linear, GitHub, and Jira. |
| **`packages/core/`** | `agentic-odi-core` | Core domain models, services, and repositories for Agentic ODI; includes candidate proposal extraction and review, plus Stage 6 candidate solutions linked to the outcomes they serve. |
| **`apps/cli/`** | `agentic-odi-cli` | Command-line interface for Agentic ODI. |
| **`apps/mcp-server/`** | `agentic-odi-mcp-server` | FastMCP server for Agentic ODI: the tool surface for Jobs, Steps, Desired Outcomes, Customer Outcomes, Evidence, proposals, Segments and Strategy, plus a read-only `odi://` resource view of the same records. |
| **`apps/studio-api/`** | `agentic-odi-studio-api` | FastAPI sidecar for the Agentic ODI Living Studio. |
<!-- END GENERATED: packages -->

Inside `packages/core` there are four groups, and the rules between them are
written down rather than implied — with `errors.py`, the exception hierarchy, open
to every group. **Domain** (`models.py`, `evaluation.py`, `mapping.py`,
`corpus.py`) is the vocabulary and imports no other group. **Persistence**
(`repository.py`, `sqlite_repository.py`, `intent_store.py`, `events.py`,
`factory.py`, `integrity.py`, `migrations.py`) stores what the other groups
decide and may not import methodology —
`tests/test_architecture.py` enforces that one rule, and also refuses a new core
module that belongs to no group. **Methodology** (`services.py`, `segmentation.py`,
`strategy.py`, `router.py`, `messages.py`, `steve_jobs.py`) owns the service door,
which is `services.py`. **Contract** (`contract.py`, `errors.py`, `remote.py`,
`schema.py`, `connection.py`, `consent.py`) is the MCP wire protocol; anything may
import it and it imports no persistence or methodology. The full table, and the
reason `contract.py` is not its own package yet, is in
[ADR 0005](docs/architecture/adr/0005-core-layers-and-the-contract-split.md).

## Contributing

Before proposing features or architectural changes, read [`VISION.md`](VISION.md)
(long-term product direction) and [`CONSTITUTION.md`](CONSTITUTION.md)
(non-negotiable principles and boundaries).

Open a pull request against the **default** tier in
[`.agents/workflows/test.md`](.agents/workflows/test.md) — that is the bar.
The fast tier (pytest on the changed packages, `uv run ruff check .`) is a
quick answer on the changed slice; the full tier (the studio build and the
browser e2e suite) is CI's job and is not asked of anyone before they open a
pull request.

```bash
uv run ruff check . && uv run ruff format --check .
uv run python scripts/verify.py --changed  # PR bar; see .agents/workflows/test.md
uv run python scripts/doc_check.py   # documented commands, paths, routes, env vars, and the assistant-ui ledger hold up
uv run python scripts/docs_index.py --write   # regenerate the Code Overview table from the workspace
```

See [Development](docs/development.md) for the frontend checks, the coverage
map, and how every pull request is automatically risk-classified.
The browser-level Studio suite runs in its own non-blocking CI job; set the
repository variable `AGENTIC_ODI_E2E` to `false` to skip it.

A `dependencies` CI job fails a pull request that pins a high-severity advisory
in the Python, npm, or Cargo dependency set. Accepted advisories live in
`security/audit-ignore.toml` with an expiry date; see
[ADR 0008](docs/architecture/adr/0008-dependency-advisories-are-a-gate.md).

## Brand

**Odi the Otter** is the mascot — a golden-ratio-derived pixel otter appearing in
the CLI, the Studio, the desktop icon, and this page. The artwork is original,
generated by a committed script, and documented in
[brand/README.md](brand/README.md).

```bash
uv run python brand/tools/render.py   # regenerate every Odi asset
```

## License

MIT — see [LICENSE](LICENSE).

---

<div align="center">

*Let's build AI that builds what people actually need.*

</div>

## Maintainer Operations (Software Factory)

- **Next 3 Actions Queue:** See [`factory/README.md`](factory/README.md) for the decoupled maintainer-only PR/claim queue (`scripts/factory_queue.py` + `factory/index.html`).