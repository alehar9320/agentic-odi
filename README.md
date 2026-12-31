<div align="center">

<img src="brand/assets/odi-mascot-256.png" alt="Odi the Otter" width="150" />

# Agentic ODI

[![CI](https://github.com/alehar9320/agentic-odi/actions/workflows/ci.yml/badge.svg)](https://github.com/alehar9320/agentic-odi/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/alehar9320/agentic-odi/branch/main/graph/badge.svg?flag=python)](https://codecov.io/gh/alehar9320/agentic-odi)
[![Python](https://img.shields.io/badge/python-3.10%2B-blue.svg)](https://www.python.org/downloads/)
[![uv](https://img.shields.io/badge/uv-managed-green)](https://docs.astral.sh/uv/)
[![Ruff](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/astral-sh/ruff/main/assets/badge/v2.json)](https://github.com/astral-sh/ruff)
[![FastMCP](https://img.shields.io/badge/FastMCP-powered-orange)](https://github.com/jlowin/fastmcp)
[![pytest](https://img.shields.io/badge/tests-pytest-blue)](https://pytest.org)
[![MCP](https://img.shields.io/badge/Model%20Context%20Protocol-enabled-8A2BE2)](https://modelcontextprotocol.io)
[![Buy me a coffee](https://img.shields.io/badge/Buy%20me%20a%20coffee-FFDD00?style=for-the-badge&logo=buymeacoffee&logoColor=000000)](https://buymeacoffee.com/signup)

### Your roadmap is a guess. This makes it evidence.

An **MCP server** that hands your agents verified customer outcomes — the jobs,
desired outcomes, and opportunity scores that rank them.

**Try it now — nothing to install, nothing to connect.** Open the Studio in any
browser and it works from the first minute: canvas, thread, and assistant all
run on your device, with no account and no server. The local app (any OS) and
the sidecar elevate your capabilities when you're ready — they never block you.

[![Open the Living Studio](https://img.shields.io/badge/Open%20the%20Living%20Studio-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)](https://agentic-odi.alehar.workers.dev/)
[![Open the sample workspace](https://img.shields.io/badge/Open%20the%20sample%20workspace-1e293b?style=for-the-badge&logo=githubpages&logoColor=white)](https://alehar9320.github.io/agentic-odi/sample/)

Want to see what it produces first? [Open the sample
workspace](https://alehar9320.github.io/agentic-odi/sample/) — a read-only job,
its scored outcomes, and the evidence behind them, generated from a committed
fixture and labelled a sample on every row.

> **[![Experimental](https://img.shields.io/badge/Experimental-1e293b?style=for-the-badge)](https://github.com/alehar9320/agentic-odi)**

<img src="website/assets/og.png" alt="Agentic ODI — your roadmap is a guess. Verified customer outcomes, jobs, and opportunity scores, served over MCP." width="640" />

The project card, rendered from the committed source by
`website/tools/make_og.py`.

</div>

---

## Why this exists

- **Roadmaps are set by whoever talks loudest.** Decisions default to seniority,
  not evidence.
- **Teams build features for customers who never asked.** The idea gets
  validated; the outcome never does.
- **Agents are fluent in everything and grounded in nothing.** A model will
  confidently invent your customer.

## What you get

| What you get | Where to look |
|---|---|
| **A brain for customer needs.** Jobs, desired outcomes, evidence, and opportunity scores in one store — queryable by any MCP client. | [The method →](docs/method.md) |
| **The other half of ODI.** Stage 5 clusters the scored outcomes into segments — a group of people plus a functional job, never a demographic — and Stage 6 recommends the one innovation path those segments support, with every path it rejected and why. | [The method →](docs/method.md) |
| **A conversation, not a form.** The Living Studio opens on a quiet anchor — **Find what's worth building.** — with the composer focused. When you ask for context, the agent speaks first, and the answers come back as a brief you can edit line by line. Every claim in a reply names the record behind it, or says it is a hypothesis. | [The Living Studio →](docs/living-studio.md) |
| **One palette for the whole studio.** `Cmd/Ctrl`+`K` opens the same command palette from the thread, a lens, Settings, and Customize: filter the slash commands and panel destinations, move with the arrow keys, open with `Enter`, and `Escape` returns focus without touching your draft. It never sends a message to the model. | [The Living Studio →](docs/living-studio.md) |
| **A document when the conversation needs one.** `/brief` writes the decision brief from the canvas — the ranked bets, the records behind each, what argues against them, and the next evidence to collect — as Markdown a review can read with or without the Studio. Provenance travels with it: demo rows are excluded from every count and labelled. | [The Living Studio →](docs/living-studio.md) |
| **Evidence becomes outcomes.** An ingested record is mined into a scored, approvable outcome proposal — statement, direction, importance, satisfaction, and a stated confidence, with its rationale and the quote it came from. The mining is deterministic and offline. | [The method →](docs/method.md) |
| **Candidates linked to underserved outcomes.** Evidence is mined into candidate proposals (statement, importance, satisfaction, confidence, rationale) that can be reviewed, edited, approved as outcomes, or rejected — all with full traceability. | [The method →](docs/method.md) |
| **A catch-up that means something.** Writes emit signals — an outcome re-scored, evidence promoted, a job map completed — stored in the same event log and read by the CLI, any MCP client, and the Studio's bell. In the browser with no sidecar, local job, outcome-score, opportunity-crossing, and evidence-capture facts (`job_added`, `outcome_scored`, `opportunity_crossed`, and `evidence_ingested`) are recorded into the device store, so the bell still fills. Nothing is invented, the feed is deduped, and sidecar feeds are daily-budgeted. | [CLI reference →](docs/cli.md) |
| **Connectors, without storing a credential.** Register MCP or REST connectors (Notion, PostHog, Exa, Linear, GitHub) from a trusted vendor marketplace, conversationally, or from the CLI. A listing that needs a token names the environment variable to set. | [External Connectors →](docs/connectors.md) |
| **Accepted bets written to delivery tools.** Approved outcomes and strategy bets push to Linear, GitHub, Jira, and other delivery trackers via MCP connectors — closing the loop from evidence to execution. | [External Connectors →](docs/connectors.md) |
| **Browser-first, local-second.** The Studio opens in any browser and is fully usable with no account, no server, and no sidecar: jobs, outcomes, memory, and the assistant all run locally on your device. When no sidecar is reachable the browser store is the primary path — edits save instantly with no failed `/api` calls and the receipt says "saved on this device". The desktop app (any OS) and the sidecar elevate your capabilities — local LLM proxy, connectors, MCP passthrough, updates — when you choose to add them. Start on web or mobile, then graduate to the CLI or local app as you get deeper. | [Local LLM Backend →](docs/local-llm.md) |
| **Candidates and delivery write-back.** Candidate solutions link to the underserved outcomes they serve, with opportunity scores that rank the bets worth taking; accepted candidates are written to delivery tools such as Linear so the roadmap moves from the evidence that justifies it. | [The method →](docs/method.md) |

**How you start.** Open the Studio on the web (desktop or mobile) or connect any
MCP client to the local server. Everything works right there. When you want more
power — a local model, third-party connectors, a desktop shell — install the local
app. The sidecar elevates; it never blocks. You can stay in the browser forever,
or move to the CLI and then the local app as you become more embedded in the
service.

### Also in the box

- **Typed entity links in the core domain model.** `Link` and `RelationshipType`
  in `packages/core` describe typed, AI-native relationships between ODI
  entities over a closed vocabulary (`evidence_for`, `outcome_of`, `blocked_by`,
  `duplicates`, `relates_to`), with `EntityType` naming the six entity kinds and
  `ExternalSystem` plus `external_id` pointing at a Jira, Linear, JPD, GitHub, or
  Notion target. A link validates its own pair against `LINK_PAIR_RULES`, rejects
  a self-link, and rejects a one-sided external reference; cached previews ride
  along. Both repositories persist them: a link survives a restart, filters by
  its endpoints, and rejects a duplicate relationship. The MCP tools create, list
  and remove links; the CLI surface is still to come.
- **One artifact you can hand over.** A read-only link opens a single artifact
  and its evidence on its own page — no rail, no composer, no way into the rest
  of the workspace — and states when the link expires. The link is a capability,
  not a copy of the database. With no sidecar, **Share** encodes a read-only
  landscape snapshot into the URL fragment (`/shared#s=…`) — which browsers
  never send to a server — or downloads a self-contained HTML file when a
  landscape outgrows a link.
- **A check on whether onboarding works.** Five counters — launch, first message,
  first outcome, first score, return session — appended to the same local event
  log and read back by `agentic-odi stats`. The numbers never leave the machine,
  and a counter that has not happened reads as zero rather than a guess.
- **The agent knows what you are looking at.** Select a job, step, outcome, or
  evidence record and the Studio tells the sidecar only *which* record — kind and
  id — never what it says.
- **A desktop app and an offline shell.** Tauri 2 desktop builds open on a
  branded splash that hands over to a focused window remembering its size and
  place, update themselves in the background, and a service worker precaches the
  built shell so the Studio opens with no network.
- **Odi the Otter.** The mascot appears in the CLI, the Studio, the desktop icon,
  and this page. See [Brand](#brand).

## Supported platforms

### Living Studio (Desktop App)

<!-- BEGIN GENERATED: desktop-downloads -->
Desktop builds for v0.16.0: [Linux (.deb)](https://github.com/alehar9320/agentic-odi/releases/download/v0.16.0/Living.Studio_0.16.0_amd64.deb) · [Linux (.AppImage)](https://github.com/alehar9320/agentic-odi/releases/download/v0.16.0/Living.Studio_0.16.0_amd64.AppImage)
macOS and Windows desktop builds are not published for v0.16.0 yet. See #89 and #573.
<!-- END GENERATED: desktop-downloads -->

> The desktop app self-updates in place via the Tauri updater. macOS may quarantine
> the app bundle (`xattr -d -r com.apple.quarantine '/Applications/Agentic ODI Living Studio.app'`
> if needed); Windows SmartScreen may warn for unsigned builds — choose
> "More info → Run anyway" if you trust the release.

---

### Developer CLI (Terminal Only)

Grab a prebuilt CLI archive for your machine — each one clicks straight to
`releases/latest/download/<asset>`:

<!-- BEGIN GENERATED: cli-downloads -->
[![Download Linux](https://img.shields.io/badge/Download-Linux-blue?style=for-the-badge&logo=linux&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.16.0_linux_x86_64.tar.gz)
[![Download macOS Apple Silicon](https://img.shields.io/badge/Download-macOS%20Apple%20Silicon-blue?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.16.0_macos_arm64.tar.gz)
[![Download macOS Intel](https://img.shields.io/badge/Download-macOS%20Intel-blue?style=for-the-badge&logo=apple&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.16.0_macos_x86_64.tar.gz)
[![Download Windows](https://img.shields.io/badge/Download-Windows-blue?style=for-the-badge&logo=windows&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_0.16.0_windows_x86_64.zip)
<!-- END GENERATED: cli-downloads -->

## Install

**One line, Linux and macOS (recommended for CLI).** Both installers verify the download against
`checksums.txt`.

```bash
curl -fsSL https://github.com/alehar9320/agentic-odi/releases/latest/download/install.sh | sh
```

**One line, Windows (PowerShell) (recommended for CLI).**

```powershell
iex (Invoke-WebRequest -Uri https://github.com/alehar9320/agentic-odi/releases/latest/download/install.ps1 -UseBasicParsing)
```
Every score also carries **who stands behind it**. `score_method` records whether
the number is a one-person `estimate`, a `survey`, or an `import`, and
`importance_n` / `satisfaction_n` record how many people answered. An unknown
count stays unknown — the CLI renders it as `est.`, never `n=0` — and an
`estimate` that claims a sample above one is refused before the write. See
[CLI reference](docs/cli.md#desired-outcomes) for the flags.

A score is a number with a **range**, not a point. Importing a survey with
`odi survey import <csv>` lands each outcome's mean, its sample and a bootstrap
band from the real paired responses; editing the score without a fresh band
clears the stale one, so a new number never carries an old range. A stored band
is readable with its provenance — sample, seed, confidence level, method and
computed-at, plus whether a later snapshot moved the score — through
`odi desired-outcomes get`, the `get_outcome_interval` tool and
`GET /api/outcomes/{id}/interval`. A score with no band reads as `no band`, not
as a zero-width range, and a stale band says so.

A band is not just reproducible in principle: the accepted survey import keeps
the exact paired responses behind it, de-identified (an opaque per-pair token and
the two numbers), in the append-only log behind a named provisional retention
convention. So a stored band names the input set it came from and can be
reproduced bit for bit after a restart, and the inputs are dropped in the same
write that clears a stale band — a later reader can never reproduce a band for a
score that no longer exists. Read them with `get_outcome_inputs`,
`GET /api/outcomes/{id}/inputs`, or the CLI local backend; `null` means nothing
is retained, a distinct state from a retained set and never an empty list that
would read as zero responses.

A score says a need is unmet; it does not say whether a solution exists and is
merely disliked. The **alternatives inventory** records what a customer uses
today for each Job — a product, a service, a workaround, a manual process, or
`nothing` — and rates each against an outcome with the customer's own `adequacy`
(1–10). The explicit three-state query distinguishes "we asked and there is
nothing" from "we have not asked", so an un-inventoried outcome is never rendered
as "no solution". Record it with `odi alternatives add|list|link|show`, the
`add_alternative` / `link_alternative` / `get_outcome_alternatives` tools, or the
Studio API. The browser-only Studio records and reads the same inventory from
its local store, so the outcome card and landscape facets work without a
sidecar. Read a whole Job's inventory in one call with `odi alternatives
links`, the `list_alternative_links` tool, or `GET /api/alternative-links`, and
one outcome's solution state with `get_has_existing_solution` or `GET
/api/outcomes/{id}/existing-solution`. The Studio shows the recorded
alternatives on the outcome detail and offers an **Only workaround** facet on the
landscape, so an outcome whose only recorded solution is a workaround can be
pulled out of the ranking without turning an un-inventoried outcome into a
workaround.

`odi top` answers "what should we build next?" from the measured section only —
highest low end of the band first — naming the thin and unscored outcomes it
left out, and `odi coverage` reports that split. An estimate can no longer
outrank a measured score.

A score says *which outcome* to chase; the job map says *who* is underserved.
Stage 5 clusters a job's scored outcomes by the step they attach to, and Stage 6
recommends one of three paths — differentiated for an underserved segment,
disruptive for an overserved one, new-market for outcomes that map to no job in
the store — recording the two it rejected. An outcome that joins no cluster is
reported as unclustered, never inflated into a market.

**Direct download buttons.** One-click links to the latest platform assets:

[![Download Linux](https://img.shields.io/badge/Linux-odi__latest__linux__x86__64.tar.gz-blue?logo=linux&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_latest_linux_x86_64.tar.gz)
[![Download macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-blue?logo=apple&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_latest_macos_arm64.tar.gz)
[![Download macOS Intel](https://img.shields.io/badge/macOS-Intel-blue?logo=apple&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_latest_macos_x86_64.tar.gz)
[![Download Windows](https://img.shields.io/badge/Windows-odi__latest__windows__x86__64.zip-blue?logo=windows&logoColor=white)](https://github.com/alehar9320/agentic-odi/releases/latest/download/odi_latest_windows_x86_64.zip)

Every [release](https://github.com/alehar9320/agentic-odi/releases/latest) also
carries a per-platform SHA-256 table, and the `latest.json` manifest the desktop
updater fetches is written and verified by `scripts/release_manifest.py` in the
Tauri release workflow. See [Installation](docs/installation.md) for the archive
list, the install layout, the updater, and how a release is cut.

**Package managers.** The CLI is a `uv`-managed Python workspace, so you can run
it from source with [uv](https://docs.astral.sh/uv/) instead of a binary:

```bash
uv sync --all-packages
uv run odi --version
```

**Run the full stack locally.** Prerequisites: Python 3.10+,
[uv](https://docs.astral.sh/uv/), and Node.js for the Studio build.

```bash
git clone https://github.com/alehar9320/agentic-odi.git
cd agentic-odi
uv sync --all-packages              # install the whole workspace
npm --prefix apps/studio ci         # install the Studio's dependencies
npm --prefix apps/studio run build  # build the Living Studio once
uv run python scripts/dev.py        # start the MCP server + Studio together
```

| Service | URL |
|---|---|
| MCP Server | http://localhost:8000/mcp |
| The Living Studio | http://127.0.0.1:8100 |

Run the MCP server on another port with `python -m agentic_odi_mcp_server --port 8010`
or `AGENTIC_ODI_MCP_PORT=8010`. The flag wins over the environment variable.

- **Hot reload:** `npm --prefix apps/studio run dev:full` (Vite on
  http://localhost:5173).
- **Desktop app:** `npm --prefix apps/studio run tauri dev`.
- **Optional test tooling.** The default `npm ci` above deliberately skips
  Playwright, Chromatic, and the Tauri CLI so a clone, a lint-only job, and a
  restricted sandbox never wait on a browser they will not use. Install that
  tooling in one command when you need the end-to-end, visual, or desktop
  paths: `npm --prefix apps/studio run tooling:install` (then
  `npm --prefix apps/studio run test:e2e` or `... run test:visual`). The e2e
  scripts call the tooling check first, so a missing browser is a named error
  rather than a silent skip.
- **No model? No problem.** Without an OpenAI-compatible LLM every job, step,
  and outcome stays editable by hand. See [Local LLM Backend](docs/local-llm.md).
- **See the tree with its counts.** `odi themes rollup <id>` says how many outcomes a theme and
  the themes filed under it hold, how many of them carry a score, and what the top opportunity in
  that branch is. It is one set of ids, so an outcome sitting on a parent *and* on two children
  counts once, and nothing is stored to make the number — a theme nothing has been filed under
  reads `no outcomes yet` and a branch nobody has scored reads `nothing measured yet`, never a
  `0.00` that looks like a measurement. The same read answers `get_theme_rollup` and
  `list_theme_rollups` over MCP, and `--with-children` lets one theme stand for its whole branch
  in `desired-outcomes search`. The copilot can draw the tree itself as a
  `theme-tree` card.
- **Bring a research file in.** `odi desired-outcomes import outcomes.csv --job-id
  <id>` files a spreadsheet of outcomes row by row through the same door as `add`: a
  row the CLI would refuse is refused with its line number in the file and the rest
  still land, `--dry-run` prints the run without writing it, and a theme name that
  matches nothing — or matches two — leaves its rows unfiled and says which lines.
  An `.xlsx` goes through the same validator with `pip install
  'agentic-odi-core[xlsx]'`: stored values only, never a computed formula, and never
  a guessed sheet — `--sheet Backlog` when more than one tab has rows.
- **A real conversation runtime.** The Studio uses assistant-ui over its
  sidecar-owned transcript, with attachments, tool traces under one foldable
  work row per turn, opt-in approvals for
  chat writes and unknown tools, and branch-aware editing and regeneration.
  Every turn says who said it and when: your own turn carries a name, an
  initial, and a time, the agent's carries its sparkle avatar, and a restored
  turn keeps the moment it was written while a turn with no time shows none.
  The thread sits under a title bar that names the inquiry and quietly flags a
  sample or offline canvas. Settings → About says where the app is running —
  desktop app, installed web app, or browser tab — and whether the offline
  shell is on, and offers an opt-in, redacted local diagnostics preview; no
  report is uploaded. It also reopens the active thread and visible branch after a reload. See
  [The Living Studio](docs/living-studio.md).
- **Just the CLI:** it is local-first, so data commands need no server at all.

```bash
odi jobs list
odi desired-outcomes list --job-id <id>
odi studies open --job <id> --name "Invoice sweep" --wave 1   # one pass; re-running is a new wave
odi desired-outcomes search --text "three days" --min-score 10  # same query as GET /api/outcomes/search
odi segments run --job <id>          # Stage 5: who the scored outcomes point at
odi strategy propose                 # Stage 6: the bet, and the paths it beat
odi themes assign --theme <id> --outcome <id>  # file outcomes under a named theme
odi themes rollup <id>                    # what that theme's branch holds, and its top score
odi signals unread                    # what changed while you were away
odi score 8 2                        # → 14.00
odi score                            # score many outcomes at the keyboard
odi                                  # interactive chat in a terminal
```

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

In the Studio a scored chat outcome is a two-turn act: the agent must first ask
the person three to five questions about the claim — one of them about what the
customer does today and what that costs — and the person answers, or skips with
a reason, on the card in the thread before the number is recorded. The questions
travel with the score as its `claim_check`, so a number never arrives without
the basis behind it. The sidecar refuses a scored `add_outcome` without a
resolved plan, opening a three-question fallback plan if the agent skipped
`prepare_score`, and refuses a scored `update_outcome` because it cannot carry
a plan's basis. By-hand `POST /api/outcomes`, the CLI, and direct MCP use stay ungated.
See [The Living Studio →](docs/living-studio.md).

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

The server speaks the Model Context Protocol over HTTP and gates every request
with the per-install bearer token issued on first boot to
`~/.config/agentic-odi/studio-token` (or `$XDG_CONFIG_HOME/agentic-odi/studio-token`
when `XDG_CONFIG_HOME` is set; override the file path with
`AGENTIC_ODI_STUDIO_TOKEN`). Any MCP client can reach it with that token in the
`Authorization` header:

```json
{
  "mcpServers": {
    "agentic-odi": {
      "url": "http://localhost:8000/mcp",
      "headers": {
        "Authorization": "Bearer <token-from-studio-token-file>"
      }
    }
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
| [Development](docs/development.md) | Lint, types, and frontend checks. |
| [The assistant-ui ledger](docs/assistant-ui-ledger.md) | Every assistant-ui capability, and the one honest state it is in. |
| [Agent Assignment](docs/agents.md) | Which agents take issues, how to claim one, and when a claim expires. |
| [Roadmap](docs/roadmap.md) | Where to see what shipped, what is in review, and what is queued. |
| [Superpowers](docs/superpowers.md) | Pi, OpenCode, and Freebuff integration. |
| [Configuration](docs/reference/configuration.md) | Every environment variable, its default, and the form it accepts. |
| [Test Coverage Map](docs/test-coverage.md) | Every test file and the source it exercises. |
<!-- END GENERATED: docs -->

Every guide is also published on the
[project site](https://alehar9320.github.io/agentic-odi/docs/), rendered from
these files. The site adds a quick start, a generated MCP tool reference, the
connector catalog, and client-side search over every page (`Ctrl`/`Cmd`+`K`).

## Community & Support

- **Questions and bugs.** [Open an issue](https://github.com/alehar9320/agentic-odi/issues)
  and say what you expected and what happened.
- **Experimental, and honest about it.** This is a feasibility test for using MCP
  with Outcome-Driven Innovation, and we don't publish dates.
- **Buy me a coffee.** If this saved you a roadmap argument,
  [the maintainer takes coffee](https://buymeacoffee.com/signup).
- **Brand.** Odi the Otter is documented in [brand/README.md](brand/README.md).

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
| **`apps/studio-api/`** | `agentic-odi-studio-api` | FastAPI sidecar for the Agentic ODI Living Studio, serving its built shell under a strict Content-Security-Policy. |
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

Open a pull request against the `--changed` (fast) tier in
[`.agents/workflows/test.md`](.agents/workflows/test.md) — that is the bar;
run `--default` before asking for merge review (adds repo-wide `mypy`, Studio
units/build/bundle budget, and the site build). The `--full` tier (and
CI-only e2e/Tauri/audit jobs) is CI's job and is not asked of anyone before
they open a pull request.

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
