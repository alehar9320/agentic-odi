---
title: The Living Studio
blurb: The chat-first interface, its first run, and the desktop app.
nav_group: Get started
nav_order: 2
slug: studio
---

# Running The Living Studio

**The Living Studio** is the conversational GUI for Outcome-Driven Innovation:
an interactive Opportunity Landscape, Universal Job Map, and WYSIWYG Impact
Simulation, paired with an autonomous agent connected to the MCP server.

The Studio runs three ways locally, plus a hosted deployment. All of them serve
the same SPA, which talks only to the sidecar on `http://127.0.0.1:8100` — the
SPA never contacts MCP or the LLM directly.

## Architecture

```text
┌────────────────────────────┐  /api (JSON)  ┌───────────────────────────────┐
│  Living Studio SPA         │ ────────────▶ │  apps/studio-api (sidecar)    │
│  React + TS + Vite         │  /api/chat    │  FastAPI on 127.0.0.1:8100    │
│  (browser or Tauri webview)│ ◀──────────── │  - config / health / canvas   │
└────────────────────────────┘  SSE stream   │  - steps / outcomes (via MCP) │
                                             │  - /api/chat (LLM tool-loop)  │
                                             │  - conversations + PM memory  │
                                             └───────────────┬───────────────┘
                                                             │ MCP (HTTP)
                                                             ▼
                                             ┌───────────────────────────────┐
                                             │  apps/mcp-server :8000/mcp    │
                                             └───────────────────────────────┘
                                                             ▲
                                                             │ OpenAI-compatible
                                             ┌───────────────┴───────────────┐
                                             │  Your local LLM backend       │
                                             └───────────────────────────────┘
```

## Interface

The Studio opens as a conversation, not a dashboard.

| Surface | What it does |
|---|---|
| **First paint** | The window opens already the right colour. `apps/studio/index.html` carries an inline `<style>` with the background and the shell grid (bar, rail, stage) and a short inline script that resolves the theme — the stored `studio.settings` choice, or `prefers-color-scheme` when nothing is stored — and sets the class on `<html>` before the module bundle parses. React replaces the shell on its first commit, so there is no white flash and no dark-then-light flip. The inline colours are copies of `--bg` and `--line` in `src/styles/theme.css`, and `src/styles/bootShell.test.ts` fails if the two drift apart. |
| **First minute** | The studio opens on one question — what do you want to win — with three starters and the composer already focused. Nothing covers the stage: no tour, no form, no required step, and no warning about a server nothing you have done needs yet. After the first exchange, at most one quiet line suggests the next thing (add context, or capture the evidence a score is missing). It sits above the composer, never over the thread, and can be dismissed forever. |
| **Product tour** | An optional four-step tour: what the studio is, which ambition brought you here, the live state of your sidecar/MCP/model (with inline repair when the model is down), and where the outcome lands. The four doors are **I have one in mind**, **My boss handed me a priority**, **Help me find the next one**, and **Pressure-test a bet**; each starts the matching conversation. The last scene plots the scored sample outcome on the landscape beside two comparisons and names the evidence the sample is missing. It ends on one honest choice: **Start your own job** removes every record the tour made (and never a job you made), or **Keep the sample to poke at** leaves the sample marked. It never opens by itself: **Show me around** on the home stage opens it, and **Settings → About → Take the tour** opens it. |
| **Context conversation** | Opened when you ask for it — the **Start with you and your team** starter, the context hint, `/start`, or Settings. A five-turn introduction in the chat, led by the agent: who you are and your team, who feels the problem first, what they are trying to win, where it breaks, and what you already have. One question at a time, examples shown as muted text, with **Skip this question** and **Explore on my own** always available. The five answers come back as an editable card, in your words; skipping stores nothing, and progress is kept as a draft. |
| **Hero** | One headline above the composer. A first run holds a single invitation — *What do you want to win?* — and never changes while you think. With context or canvas data it becomes a quiet rotation: a greeting (time of day, plus your name if you set one in Settings), the product/job you set up, or what is already on the canvas. It stays still under `prefers-reduced-motion`. |
| **Starter cards** | Above the composer, three canvas-aware conversation cards name a situation the person is actually in rather than one of our nouns: **Turn 40 interview notes into one bet**, **Find what the churn spike is telling you**, and **Inherit a roadmap without inheriting its assumptions**. An empty canvas always offers those three, in that order; once the canvas holds outcomes or jobs the second and third swap to **Pressure-test a bet** and **Capture what you heard**. Each card carries a subtitle and the artifact it produces (`artifact` on `StudioSuggestion`), which the card layout (#317) renders. Select one to start that prompt in the thread — the prompt is sent verbatim, and it opens with the material the person brings. **Where to focus** remains a separate, quiet shortcut. |
| **Composer** | Docked at the bottom of the transcript. `Enter` sends, `Shift`+`Enter` adds a line, `Cmd/Ctrl`+`K` focuses it, `/` opens the command palette, and the paperclip attaches a text file or an image. Files can also be dropped anywhere on the composer or pasted from the clipboard (a clipboard carrying both text and a file keeps the text and attaches the file), and each one is shown with a size (and a thumbnail, for images) plus a remove control before it is sent; a file whose format the studio does not accept is refused with the reason instead of becoming a chip that promises content the model will never see, and a file it accepts but cannot turn into content stays on the chip marked *Could not read this file*, with send disabled, until it is removed. The hint row's **Model** control lists the ids the configured backend reports and writes the choice through the same Settings store as the Base URL field. The send button becomes a stop button while a reply streams. Selecting prose in a reply shows **Quote**; one click puts the passage in the composer as a verbatim blockquote attributed to the reply, removable without touching the question you typed, and it is sent as part of the question. On an empty draft `↑` recalls the message you sent last — again for the one before it — and `↓` walks forward and finally restores the draft you were typing; inside a multi-line draft the arrows keep their native caret behavior. |
| **Regions** | Three regions, one direction. The **drawer** (left) holds what you are working on, the **mainstage** (middle) holds the work itself, and the **right region** holds exactly one detail at a time. `openDetail(panel, subject?)` is the only way into the right region and it is reached from a mainstage element that offers it, so deeper is right and backing out is left; the top bar's settings, health, and version controls may open it directly because the bar is the system region, not a navigation region. Opening a detail closes nothing else, and no state exists in which two regions show the same subject. The contract is declared once in `src/state/regions.ts`. |
| **Bar** | The only persistent chrome: home, **New thread**, catch-up, live model status, **Customize**, and settings. **New thread** shows its words above 720px and is named *Start a new thread* at every width; it is switched off with the reason *This thread is already new.* when there is nothing to leave, asks — *A reply is still coming. Stop it and start a new thread?* — only while a reply is in flight, and otherwise gives the thread back for ten seconds through **Undo** on the toast. Starting one creates no conversation until the first message, and moves nothing on the canvas. Home starts a new thread (clears the transcript, closes any open surface, returns to the empty stage), with the same mid-stream confirmation and ten-second Undo as the New thread control. |
| **Customize** | The one place to manage connectors. It replaces the conversation while open (the bar stays, so leaving is one gesture) and shows three bands: what is installed, read from the same `connectors.json` the CLI uses; a handful of curated picks as non-gating examples; and the marketplace, populated from the trusted vendor registry so a listing can be added by id. Capability areas filter the shelf, a listing that needs a token names its environment variable and stores nothing, a listing that cannot be installed says why, and an unreachable marketplace is reported rather than shown as an empty list. A studio with nothing installed suggests a connector when one would help; dismissing the suggestion keeps it dismissed. |
| **Settings** | Five named sections behind a left-hand index — **Model**, **Connections**, **Data**, **Updates**, **About** — not one long scroll. The index is the only door to a section, and the open one is marked and remembered per browser, so reopening Settings lands where you left off; an id that is no longer a section falls back to Model. The blocks are the ones that used to sit in one column: Model holds the endpoint, key, and model; Connections holds the studio bridge, the service status rows, the capabilities table, the connector list, and the preset catalog; Data holds your context, your name, and the actions that start fresh or sync the canvas; Updates holds the update row, the tour replay, and the install prompt; About holds the build facts, the diagnostics export, and the essay about how the studio works. Each service's status is stated once, and a section is never hidden because the sidecar is down — Connections says what still works without it. |
| **Rail** | Above the conversation, and only once the thread has produced something: `Records · N`, `Where to focus · N`, `Steps in the job · N`, `Who this is for · N`, `What customers said · N`, `What I know · N`. The names are the plain-language destinations from #637; the panel ids, the slash commands and the older search keywords stay as they were, so nothing a person already learned stops working. Every item is derived from the canvas and the memory, so the strip is a record of the work rather than a fixed menu. |
| **Lens** | A view docks to the right of the thread on wide screens and becomes a full-height sheet on narrow ones. The transcript and the composer stay on screen and stay usable; `Esc`, **Close**, or the rail chip closes it. The header names the detail and, when a real step backs it, its place in the job above the title — *Step 2 of 4 • Locate* — with **Expand**/restore and **Close** beside it; the width the person last chose comes back on the next open. Closing puts focus back on the chip that opened the lens, so `Esc` never drops the caret into the composer behind it — that only happens when nothing else is open. Every lens ends in one sentence that re-enters the conversation — *Ask which to chase*, *Walk me through the job*, *Weigh the evidence* — so leaving a view is never a return to a menu. Settings and catch-up use the same lens. In the Records lens a row is a button: it opens that one record below the tables with every field the store holds, its id behind **Copy id**, and each parent that exists as a filter that narrows the tables without leaving the lens. Where the store knows nothing it says so — `—` for an absent value, `unscored` for an outcome with no score, and the plain line *This record stores only the fields above — no author and no timestamp.* |

Replies render Markdown (headings, lists, emphasis, inline and fenced code).
While a turn has produced no text yet, an activity line names the phase (*Waking
the model*, *Opening your studio tools*, *Thinking*) with a shimmer and an
elapsed hint; the phase is announced once to assistive technology, and the reply
is marked busy until it settles so a screen reader reads the answer, not every
token. A turn that used your tools folds what it did into one work row —
*Working… · 3 calls* while it runs, *Worked for 12s · 3 calls* once it settles —
open on the way, closed at rest, and reopening it shows the turn's own record
rather than a summary the model wrote: reasoning in a disclosure that opens while
it is being written and collapses to *Thought for Ns*, then each MCP call as a
trace chip. A write still asking permission is never folded in: it stays unfolded
beside the answer until you answer, because a question is not history. Prose,
sources, and generated surfaces sit outside the row, and a turn that only thought
needs no row at all. A conversation reopened from the store counts its calls
without a duration — only the browser that watched the run owns the clock.

### Slash commands

Type `/` to open the palette. `Up`/`Down` move, `Enter` or `Tab` runs the
selected command, `Esc` closes it. While an input method is composing — Japanese,
Chinese, Korean, or any other — its keys are never interpreted: `Enter` and the
arrows choose a candidate, they do not run, move, dismiss, or send. Commands are
handled in the SPA and never call the model, so they work when it is offline.

| Command | Effect |
|---|---|
| `/help` | Every command, as a notice in the transcript |
| `/start` | Resume the context conversation |
| `/new` | New conversation |
| `/home` | Return to the empty stage |
| `/jobs` | Job summary, then the job map |
| `/landscape`, `/jobmap`, `/segments`, `/evidence`, `/records`, `/dashboard`, `/settings` | Open that lens beside the conversation |
| `/brief` | Open the decision brief — the document a review reads, ready to download or print |
| `/impact`, `/capture` | Start the conversation that produces the card. `/capture` falls back to the offline form when no model answers. |
| `/status` | Model, MCP, context, and canvas status |

Unknown commands produce a transcript notice pointing at `/help`.

### The product tour

The stage is the front door; the tour is an answer to "show me around", not a
gate. It is skippable at every step (`Skip the tour` or `Escape`), resumable
(progress is stored after every transition in `localStorage["studio.onboarding"]`),
and replayable from **Settings → About** with **Take the tour**. Nothing opens it
automatically, and a fresh
install writes no record until the person asks for it.

Everything lives in `apps/studio/src/onboarding/`:

| File | Role |
|---|---|
| `content.ts` | Steps and goal copy as typed data — the only place the words live |
| `machine.ts` | Pure state transitions, no React or storage |
| `storage.ts` | Versioned, defensive `localStorage` persistence |
| `OnboardingProvider.tsx` | Explicit opening, persistence, replay |
| `FirstRunWizard.tsx`, `steps.tsx`, `onboarding.css` | The dialog |
| `../features/flags.ts` | The `firstRunWizard` toggle |

`App.tsx` only wires the provider and the wizard around the existing shell;
the chat, canvas, and sidecar code are untouched.

#### Toggling the tour

`firstRunWizard` defaults to on. Resolution order, highest first:

| Source | Example | Use |
|---|---|---|
| Query parameter | `?flags=firstRunWizard:off` | QA a build without rebuilding |
| Local override | `localStorage["studio.flags.firstRunWizard"] = "off"` | Per-browser opt-out |
| Build environment | `VITE_STUDIO_FIRST_RUN_WIZARD=off npm --prefix apps/studio run build` | Ship it dark |
| Default | on | |

Accepted values are `1`/`0`, `true`/`false`, `on`/`off`, `yes`/`no`, and
`enabled`/`disabled`. With the flag off, no dialog renders, no onboarding state
is written, and Settings hides the replay action.

### The first-run introduction

The stage's **Start with you and your team** door opens a five-turn
introduction, in the order a colleague would ask: what you are working on and
your part in it, who feels the problem first, what they are trying to win,
where it breaks, and what you already have. The agent speaks first and asks one
question at a time; the two example answers under the composer are illustrations
and never quick replies, so a click can never store an example as the answer.

Every reply is kept whole as a quote and its turn gets the sentence, capped at
280 characters. Skipping stores nothing; **Explore on my own** and `Escape`
close without saving a partial brief. Progress lives in
`localStorage["studio.intro"]`, so a reload resumes on the same turn. The five
answers become a card of five lines, each editable in place (Enter saves,
Escape cancels), with one primary **Looks like me** and a quiet **Skip the
rest**. Accepting writes `StudioBrief` — now with optional `role`, `team`, and
`evidence_at_hand` — and creates or updates the Job through the same path the
old panel used. No sidecar call and no model are needed.

A `studio.setupDraft` from the five-field panel is migrated once into turns 1–4
and its vision line into a note, then removed. The introduction is behind the
`firstRunIntro` flag, which defaults to on and resolves in the same order as the
tour: `?flags=firstRunIntro:off`,
`localStorage["studio.flags.firstRunIntro"]`, then
`VITE_STUDIO_FIRST_RUN_INTRO`. With it off, the old `SetupConversation` stays
mounted for one release.

| File | Role |
|---|---|
| `apps/studio/src/lib/intro.ts` | Turns, parsing, proposed defaults, draft storage, migration, and brief mapping |
| `apps/studio/src/components/setup/IntroConversation.tsx` | The conversation and the editable summary card |
| `../features/flags.ts` | The `firstRunIntro` toggle |

### Guidance, not gates

Nothing is a prerequisite. The home stage keeps a dashed **Start with you and
your team** pill, and the introduction reopens exactly where you left off.
`/start` and Settings do the same. The conversation also understands a natural
reply: say "skip", "not now", or "show me the landscape" and it reacts instead
of recording it as an answer. When a brief exists, it opens on a review and asks
what changed rather than asking everything again.

After the first exchange, `lib/guidance.ts` picks at most one hint worth showing:
context the studio does not have, or the customer evidence a score is missing.
Context outranks evidence because it makes every later answer better. Dismissals
are permanent (`localStorage["studio.guidance"]`), and with nothing useful to say
the line does not render at all — a hint system that keeps finding things to say
becomes the modal it replaced.

### Without a model

A browser with no model configured is the design working, not a failure. The
Studio says so in one place and keeps going:

- The bar's model chip reads **Local**, and its accessible name and tooltip say
  *Answering from your device. No model connected.* That is read straight from
  your settings — it needs no probe, so it is true on the first paint. A measured
  answer outranks the guess: when the sidecar vouches for a model the chip reads
  **Live**, and when it reports the model is not there, **Local mode**.
  **Connecting** is reserved for an endpoint that is configured and has not
  answered yet — nobody spins for a connection they are not trying to make.
- The light that says which of those it is comes from one primitive,
  `apps/studio/src/components/status/StatusDot.tsx`: one 7 px disc in the tone's
  color, `aria-hidden` when a word already states the state, named by `label`
  when it stands alone. A `.studio-pill` is a label, not an indicator, so it
  carries no dot of its own.
- Settings answers the same question with three words, and only claims what a
  probe established: **available**, **unavailable**, or **configured, not
  checked**. A model endpoint you have typed into Settings reads the third — it
  never reads available until a health answer says so — and the MCP row is read
  by the `POST` its route accepts, so a healthy sidecar no longer reports MCP
  missing (`apps/studio/src/bff/capabilities/registry.ts`).
- A reply that no model produced carries one line, on that reply: **Local draft,
  no model connected**. It is a button, and it opens Settings. It never repeats
  on the replies around it, and nothing about it covers the thread.
- The work still happens. `apps/studio/src/bff` is the studio's own BFF running
  in the browser: the conversation, the canvas, and memory are read and written
  in IndexedDB, and the deterministic assistant answers ODI questions, creates
  jobs, records and re-scores outcomes, and renders the board with no server at
  all.
- A write falls back the same way a read does. Every canvas write the UI offers —
  job, step, outcome, score correction, and the evidence capture — goes through
  `queuedWrite` in `apps/studio/src/api/studioApi.ts`: the sidecar first, and on
  a transport failure the browser store, plus an outbox record so a later drain
  can replay it. A sidecar that answers with an application error (400/401/409)
  still surfaces as a failure — the fallback is for a sidecar that is not there,
  not for one that refused.
- A capture therefore never dies with the server. `addEvidence` and
  `deleteEvidence` write to the browser's `evidence` store (schema v3 in
  `apps/studio/src/bff/store/migrations.ts`) and return `ok`, and the canvas
  overlay marks the record `pending` until the outbox drain acknowledges it. The
  board then says **Kept by this browser · will sync** (`kept_by_browser` on the
  canvas provenance) instead of letting the row read as though the server holds
  it. A write the sidecar accepted sets none of this.
- The outbox is shared by every tab in the origin, so two tabs would otherwise
  drain it and send each record twice. `apps/studio/src/bff/outbox.ts` takes a
  drain guard for the length of a run: `navigator.locks` where the browser has
  it, and a lease row in the store's `meta` store — with an expiry, renewed
  while the drain runs — where it does not. A tab that loses the race leaves the
  records pending and picks them up on the next trigger, so a closed tab's queue
  resumes instead of stalling.
- The browser store can change shape without losing what is in it. The schema
  version and one migration per step live in
  `apps/studio/src/bff/store/migrations.ts`; opening the database runs every
  registered step from the version the person has up to `DB_VERSION`, so a
  release that adds a store upgrades an existing database instead of failing to
  open it. A version bump with no migration is caught by a test before it ships.
- A half-finished interview survives a reload. `apps/studio/src/assistant/interview/persistence.ts`
  writes the conductor's draft — the answers and the question it was on — to the
  browser's `interview_drafts` store (schema v4 in
  `apps/studio/src/bff/store/migrations.ts`) on every transition, debounced to at
  most one write per second, and deletes it once the interview reaches a terminal
  state. On mount the most recent draft for the current job is read back and the
  interview reopens at the same question; a draft for another job is ignored. A
  store that throws leaves the interview usable in memory and raises no banner,
  and a submitted interview leaves no draft behind.
- When a second tab opens a newer schema, the first tab would otherwise hold the
  old connection and block the upgrade. `IndexedDbLocalStore` closes its
  connection on `versionchange` and sets `needsReload`, which the app can read
  to show "Reload to continue" rather than hanging.
- Where that work sits, and how much room it takes, is one call away:
  `bff/storageFacts.ts` reports the engine, the database name, the record count,
  the newest write the records carry, and whether the browser agreed to keep the
  store across restarts — plus the settings keys in `localStorage` by name and
  size, never by value, since one of them holds your model key. See
  [Data flow → Storage facts](architecture/data-flow.md).
- A warning strip appears only for something that actually broke: a model or
  sidecar that this session reached and then lost, or a check you asked for by
  pressing **Recheck** or running the tour's live step. Opening Settings measures
  the connections for its own rows and keeps the answer to itself — reading a
  settings panel is not an outage to announce across the window. Background health
  polls may retire a warning, never raise one.
- Settings → Base URL and Model reconnect the assistant whenever you are ready.
  Each field saves when it is left, and the section says **Saved** once an edit
  lands; a value the studio cannot use (a URL that is not an address, an empty
  model name) is refused beside the field with the reason and the last good value
  stays in effect. There is no Save button and no way for one section's edit to
  discard another's. Each section is its own module under
  `apps/studio/src/components/settings/sections/` and reports its own loading and
  failure in place, so a connector fetch that fails shows its error in the
  Connections section and leaves the Model controls beside it working.
  A keyless server on your own network (Ollama, LM Studio, anything on loopback
  or a private address) counts as configured; a public URL without a key does
  not, and `isEndpointConfigured` in `apps/studio/src/lib/modelEndpoint.ts` is
  the single place that decides, for the chip, the capability probe, and the
  chat provider.

  A configured endpoint on your own network is only reachable from a page served
  from that same device. `endpointReachability` in
  `apps/studio/src/lib/modelEndpoint.ts` compares the endpoint's host with the
  page's origin: a loopback or private-address endpoint is **device-only** when
  opened from a hosted page, and the studio says so rather than pretending it can
  connect. The capability probe reports `endpoint-model` as unavailable with the
  reason, and the bar's model chip titles it "local endpoint, not reachable from
  this page" while keeping its light unknown — use the desktop app or open the
  Studio on this device.

The user's context is sent with every chat request, so the assistant starts from
the product, audience, job, and problem rather than asking for them again.

### When the studio is not running

The first minute of a first visit never depends on a local server being up, so
nothing on screen can claim otherwise before the person has asked for something.

- The stage paints from local data: the canvas, the thread you left, and the
  composer. The request for sidecar defaults is a convenience that may fill in
  settings later; a slow or absent sidecar cannot hold the first screen behind
  it, and its failure is silent. A proxy that accepts the connection and never
  answers is bounded at 1,200 ms, so boot carries on with the defaults it already
  has rather than waiting on a reply that may never come.
- Health, connector, and capability probes wait until the browser is idle (or
  two seconds), and are given up entirely if you send a message first. A negative
  they find keeps the studio **unknown** rather than **down**.
- Sending a message is not gated on a server. The request goes to the sidecar,
  and when nothing answers at the transport level the same turn is carried by the
  browser BFF. You get an answer, labelled for what it is. The same is true of a
  model address the browser simply cannot reach — a blocked mixed-content call, a
  laptop off the network its Ollama lives on: the turn is answered on the device
  rather than failing on the first try. An endpoint that *did* answer badly (a
  rejected key) is reported, not hidden behind a local draft that looks like the
  model you asked for.
- The **sidecar isn't running** strip is for the loss of a sidecar this session
  was talking to: the assistant paused and live data froze is only said when both
  are true. It offers **Recheck** and **Start the sidecar**, is dismissible for
  the session, and clears itself the moment the sidecar answers.
- The canvas keeps showing the last thing it drew instead of going blank; a failed
  canvas is a failure panel with Retry, not an empty board. **Settings → About →
  Diagnostics** creates an opt-in, in-memory-only local bundle. It previews the
  exact JSON and byte count before Copy or Save, recursively redacts secrets,
  strips URL credentials and query strings, and contains machine metadata and
  turn counts/timings only — never messages, observations, brief, theses,
  attachments, or canvas entities. It works with the sidecar down. No report is
  uploaded, and no diagnostic capture is retained across reloads.
- **What's New** still opens in front-end-only mode; without the sidecar it
  explains that release notes are unavailable rather than showing invented notes.

On the CLI, the same condition is `BackendError("could not reach MCP server …")`,
rendered as `Error: …` followed by `Hint: Start the MCP server (python -m
agentic_odi_mcp_server)…`. When the Studio is reached through the free
Cloudflare Worker proxy, a missing `SIDECAR_URL` is reported to the browser as
`{"error": {"code": "mcp_unreachable", "suggestion": "Start the studio sidecar
…", "origin": "proxy"}}` with `X-Request-ID` echoed for support. The `origin`
marker is what tells the SPA this body came from the Worker, not the sidecar,
so the turn still falls back to the local BFF instead of reading as an answer.

### Where the Studio is running

The Studio can run in four places, and **Settings → About** says which one before
anyone starts diagnosing. One module, `apps/studio/src/bridge/runtime.ts`, answers
it; About and the diagnostics bundle read the same answer, so the two cannot
disagree.

| Host | Label | Reaches the sidecar | Offline shell |
|---|---|---|---|
| Installed desktop app (Tauri) | `Desktop app` | Directly, on the sidecar's own origin | as the shell provides |
| Installed web app (PWA) | `Installed web app` | Same origin as the page | on when a service worker controls the page |
| Browser tab on this device | `Browser tab` | Same origin; loopback | on when a service worker controls the page |
| Browser tab on a host | `Browser tab` | Same origin; remote | on when a service worker controls the page |

The **Runtime** row reads `Installed web app · on this device · offline shell on`
and never a URL or a key. The same facts travel in the diagnostics bundle under
`app.runtime` (`host`, `install`, `originClass`, `apiTransport`, `offlineShell`,
`platform`), which still carries no hostname. Host decides the API base, not what
the app can do: nothing here infers that a model is missing.

Installing is offered only where it is meaningful — in a browser, and only while
the app is not already its own window. The desktop app and an installed web app
show no **Install** control, because neither can be installed again.

### When the database failed its check

A store that is *reachable* but *damaged* is a different condition from a sidecar
that is down, and it is shown differently. The sidecar runs a bounded
`PRAGMA quick_check` when it opens the store; when that check fails it refuses
every data route with one `{"error": {"code": "store_corrupt", …}}` body and
leaves the file exactly as it found it. `/health` reports `degraded` with
`reason: store_corrupt`, while `/api/diagnostics` and `/health` stay
reachable so the failure can still be read and copied.

The SPA answers that one code with a full-page failure instead of the shell:
it names the file, shows the last backup it can find under
`AGENTIC_ODI_BACKUP_DIR` (`~/.agentic-odi/backups`), says the damaged file was
left untouched, and offers **Recheck the database** for after the person has
restored a copy. It never offers to delete or overwrite anything — that decision
belongs to the person.

The backups themselves stay bounded: after each verified snapshot the oldest
copies are pruned, keeping the newest `AGENTIC_ODI_BACKUP_KEEP` (default 14) plus
the newest copy from each of the last seven days, so a daily habit cannot fill
the disk the backups exist to protect.

### What the canvas is made of

Every canvas response carries its provenance: `live` when the sidecar read your
store, `empty` when it read your store and found nothing, and `seed` when it is
showing the built-in demonstration because the MCP server could not be reached.
The sidecar says this in the payload (`provenance.kind`, `provenance.reason`,
and record counts); it never dresses the prototype up as your data.

An empty canvas is one card, one sentence, and one Capture action: the lens shows no view switcher, export, share or filters until there is a record to act on.

The studio repeats that label where a person can see it: the rail shows a
**DEMO** or **OFFLINE** chip, the Opportunity Landscape shows a sample-data
notice, and an impact simulation must carry `provenance: live | simulated` before
it renders. The catch-up feed starts empty rather than inventing activity, and
no surface can fabricate a signal: the three example signals live only in test
fixtures. Its real content is the store's signal inbox
([The Signal Inbox](architecture/notifications.md)): the bell count comes from
`/api/signals/unread-count`, the feed loads on boot, re-reads after every canvas
refresh, and polls once a minute while the window is visible. Connector rows in Settings come from the real connector
store, grouped by capability area; nothing is pre-listed as though it were
already connected. The connector-install control explains a block in place: when
the sidecar is known to be absent, **Add** stays disabled and a sentence beneath
it says why, with one real next action (`Start the local service`), sourced from
the single `blockedReason` table and tied to the button through
`aria-describedby`. An unprobed capability is a wait rather than a failure, so
nothing is explained for a host that has not answered yet. The table already
carries wording for every capability the registry models, so a new capability
cannot ship without it; wiring the remaining blocked controls (capture, agent
send) and retiring the duplicate global banner are follow-ups.

The Opportunity Matrix is held to the same rule. It plots a point only for an
outcome the store actually scored — no default of 5 fills a missing importance
or satisfaction, and no score is computed from a pair that was never given. An
unscored outcome is therefore absent from the plot rather than sitting at its
centre as though it were measured; it appears instead under a **Not scored (n)**
list below the matrix, where **Score me** opens that outcome's score form without
inventing a rating. The shaded underserved zone is the score formula itself —
sampled from `2 × importance − satisfaction > 10` and drawn with its threshold
line — so the region a point sits in and `isUnderserved` never disagree. The
pill follows suit: a score the store never computed reads **Not scored**, never
**Served**.

The score is edited where it is read. **Adjust scores** on the card opens a
score panel (`ScorePopover`) that holds the two assumptions — importance and
satisfaction — as a slider and a number each, prints the arithmetic live as
`importance + gap = opportunity` with the underserved verdict, and saves both in
one `updateOutcome`. The stored score is shown beside the draft, and when it no
longer matches the inputs it was made from the panel says so and offers
**Recompute**; it never repairs the record on its own.

A score that was computed also says how well it is backed. The card and the
landscape's **Backed by** column read one derived helper, `scoreConfidence`, over
the `claim_check` behind the score and the evidence records linked to it, and
name one of three levels: **Verified** when every asked question was answered,
**Partly verified** when answers exist but a question was skipped, and
**Hypothesis** when there is no check or no answer — with a one-line basis
(answered count, quote count, and the distinct sources). No confidence number is
invented: the level is a function of records the store already holds, and a bare
number with nothing behind it says so rather than borrowing a measured claim's
look. On the card the indicator is itself the control that reveals the linked
quotes, through the same reveal path the **Evidence** button drives.

### The thread is the room

Capture, scoring, simulation, and decisions are conversations. The storefront
never asks the PM to leave the thread to do work: the agent asks for the
customer's words or the bet in plain language, then renders the surface that
carries it. A lens exists for reading and for people who prefer a click, not for
doing the work.

That is also enforced in the agent's system prompt: it is told to keep every
artifact in the conversation, never to send the PM to a panel, and to end each
reply with the next move as an action on the surface.

### The conversation runtime

The transcript is not a hand-rolled message list. It runs on **assistant-ui**,
a React runtime for streaming assistants, bound to the Studio's own store with
`useExternalStoreRuntime`, so the thread gains real conversation capabilities
without giving up the message model the sidecar already understands.

| Capability | What it means here |
|---|---|
| **Streaming** | `delta` frames append to the open prose part; the send button becomes stop. Prose is published once per animation frame — deltas accumulate in the turn and one render shows them all — while a citation, a tool row, the terminal frame, a cancel, and an error publish immediately and cancel any pending frame. Before the first token, the last message shows the current phase with a shimmering label and dots. When you scroll away during a reply, a keyboard-accessible **Jump to latest** control names how much arrived (`3 new · Jump to latest`) and returns you to the live end without interrupting assistant-ui's follow behavior; a polite live region announces the count once per arrival, never once per token. Empty-thread starter cards pair each suggested move with its reason, then give way to the conversation after the first turn. |
| **Silence** | A run that stops producing tokens for eight seconds shows *Still working · no new output for Ns* under the reply, while the Stop button keeps its meaning. The signal comes from assistant-ui's stall detection over text, reasoning, tool arguments, and tool results — never from a timer watching the DOM — so a long tool call reads as work, not a freeze. A dropped stream never shows it: that path ends in the failure panel. |
| **Reasoning** | `reasoning` frames render in a disclosure that starts open while the model is thinking, then reads *Thought for Ns* and can be reopened. Never persisted, never counted as the answer. |
| **Work** | What a turn did folds into one row: *Working… · 3 calls* while it runs, then *Worked for 12s · 3 calls*, closed and reopenable. Opening it is the turn's own record, not a paraphrase — the same reasoning disclosure and trace chips, in the order they arrived. A turn the browser did not watch from the start shows its calls with no duration. |
| **Tools** | Each MCP call is a trace chip with its status and a short preview of what came back. |
| **Approval** | A writing tool (`add_`, `create_`, `update_`, `delete_`, `ingest_`, `remove_`) pauses the turn until you answer **Allow** or **Don't allow**. The card names the action, not the tool: one sentence of consequence (*This creates a job.*) from the pure map in `assistant/consequence.ts`, the model's arguments as a key/value list that scrolls past six rows with the raw JSON behind a **Raw arguments** disclosure, and — after **Don't allow** — an optional reason (280 characters) that travels with the refusal so the model can propose something else. A decline is a tool result, not an error. The ask is never folded into the work row — a question is not history. |
| **Sources** | Every tool call that returned data emits a `source`, titled with the tool and a preview. Provenance is what the turn actually read; a citation is never invented. |
| **Claims** | Each declarative sentence ends with an evidence marker, and the reply arrives with a validated claim list. A chip names the source and the record (`Gong · Call with Acme`), never the tool; `Hypothesis` tags an ungrounded guess; an unmarked sentence keeps its place with a dotted underline and the accessible name *Uncited claim*. A chip opens that row in the Evidence lens, and Escape returns focus to the chip. Claims are stored with the turn, so they survive a reload; a record deleted later keeps its snapshot label and stops being a link. A seeded demo reply labels its chips **Sample** and does not count as cited. |
| **Attachments** | Attach from the paperclip, by dropping files on the composer, or by pasting a screenshot. The composer describes accepted text-like files (`.md`, `.mdx`, `.json`, `.csv`, `.yaml`, `.yml`, `.log`, `text/*`), Word documents (`.docx`, at most 25 MB), and images (PNG/JPEG/WebP/GIF, at most 5 MB); a drop or paste of anything else is refused with the reason, and a legacy `.doc` is refused with the sentence that says to save it as `.docx` or `.txt`. A turn carries at most five attachments, counting text and images together; a sixth is refused, naming the file and the limit, before the turn is sent. Chips are composed from assistant-ui `AttachmentPrimitive` (composer/sent-turn context, name, remove where applicable) while keeping Studio extraction/refusal state, size, and image preview visible. Text is extracted in the browser — `.docx` through mammoth's raw-text reader, never its HTML converter — capped at 20,000 characters with the truncation announced in the extracted text, and sent with the turn. Nothing is stored server-side. |