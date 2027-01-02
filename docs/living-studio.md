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

An installed desktop build reaches the sidecar directly: both Python sidecars
ship frozen inside the app bundle, and the shell prefers them over the `uv`
development path, so a downloaded `.dmg`/`.deb`/`.exe` serves live data with no
repository checkout. See [installation](installation.md).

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

Functional type never goes below `--text-sm` (0.78rem). Anything a person must read to use a control — the model name, the composer hint, attachment details, action labels, the message clock, the health chip — sits at that step or larger. `--text-xs` and `--text-2xs` are for decoration, never for a label.

| Surface | What it does |
|---|---|
| **First paint** | The window opens already the right colour. `apps/studio/index.html` loads same-origin `public/boot.css`, which carries the background and the shell grid (bar, rail, stage), and `public/boot-theme.js`, which resolves the theme — the stored `studio.settings` choice, or `prefers-color-scheme` when nothing is stored — and sets the class on `<html>` before the module bundle parses. React replaces the shell on its first commit, so there is no white flash and no dark-then-light flip. The stored value is read as one of three: `light` and `dark` set the class, and anything else — `system`, a value from an older build, a store that will not parse — falls through to the media query, which is the only reason the bootstrap and `resolveTheme` in `src/lib/theme.ts` cannot disagree about what to paint. The colours in `public/boot.css` are copies of `--bg` and `--line` in `src/styles/theme.css`, and `src/styles/bootShell.test.ts` fails if the two drift apart. |
| **First minute** | The studio opens on a quiet anchor — *Find what's worth building.* — with the composer already focused and three plain-language starters below it. Nothing covers the stage: no tour, no form, no required step, and no warning about a server nothing you have done needs yet. After the first exchange, at most one quiet line suggests the next thing (add context, or capture the evidence a score is missing). It sits above the composer, never over the thread, and can be dismissed forever. |
| **Product tour** | An optional four-step tour: what the studio is, which ambition brought you here, the live state of your sidecar/MCP/model (with inline repair when the model is down), and where the outcome lands. The four doors are **I have one in mind**, **My boss handed me a priority**, **Help me find the next one**, and **Pressure-test a bet**; each starts the matching conversation. The last scene plots the scored sample outcome on the landscape beside two comparisons and names the evidence the sample is missing. It ends on one honest choice: **Start your own job** removes every record the tour made (and never a job you made), or **Keep the sample to poke at** leaves the sample marked. It never opens by itself: **Show me around** on the home stage opens it, and **Settings → About → Take the tour** opens it. |
| **Context conversation** | Opened when you ask for it — the **Start with you and your team** starter, the context hint, `/start`, or Settings. A five-turn introduction in the chat, led by the agent: who you are and your team, who feels the problem first, what they are trying to win, where it breaks, and what you already have. One question at a time, examples shown as muted text, with **Skip this question** and **Explore on my own** always available. The five answers come back as an editable card, in your words; skipping stores nothing, and progress is kept as a draft. |
| **Hero** | One quiet anchor line above the composer, with generous negative space and no redundant subtext. Secondary navigation (`Start with you and your team`, `Browse problem spaces`, `Quick tour`, `Show me around`) lives in `LeftDrawer` and the Studio menu. A first run holds a single invitation — *Find what's worth building.* — and never changes while you think. A returning person with a saved job, outcome, or thread sees one calm **Pick up where you left off** card above the composer instead of that anchor; it names the record's own words and one derived next step, hides on a fresh, empty, or sample-only canvas, and is dismissed per saved target. |
| **Starter cards** | Above the composer, three canvas-aware conversation cards name a situation the person is actually in rather than one of our nouns: **Sort through customer notes**, **Spot where customers get stuck**, and **Test a product idea**. An empty canvas always offers those three, in that order; once the canvas holds outcomes or jobs the second and third swap to **Pressure-test a bet** and **Capture what you heard**. Each card carries a subtitle and the artifact it produces (`artifact` on `StudioSuggestion`), which the card layout (#317) renders. Select one to start that prompt in the thread — the prompt is sent verbatim, and it opens with the material the person brings. **Where to focus** remains a separate, quiet shortcut. |
| **Composer** | Docked at the bottom of the transcript; its shell and actions row are the vendored assistant-ui `composer` Element (`ComposerBar`/`ComposerActions`), with the Studio's runtime primitives and controls inside. `Enter` sends, `Shift`+`Enter` adds a line, `Cmd/Ctrl`+`K` opens the one command palette from any view, `/` opens the composer's slash palette, and the paperclip attaches a text file or an image. When the draft is empty, the placeholder shows a local, journey-aware hint; while typing a single-line prompt, inline ghost text predicts the rest of the intent — `Tab` inserts it and `Esc` dismisses it. Files can also be dropped anywhere on the composer or pasted from the clipboard (a clipboard carrying both text and a file keeps the text and attaches the file), and each one is shown with a size (and a thumbnail, for images) plus a remove control before it is sent; a file whose format the studio does not accept is refused with the reason instead of becoming a chip that promises content the model will never see, and a file it accepts but cannot turn into content stays on the chip marked *Could not read this file*, with send disabled, until it is removed. The hint row's **Model** control lists the ids the configured backend reports and writes the choice through the same Settings store as the Base URL field. The send button becomes a stop button while a reply streams. Selecting prose in a reply shows **Quote**; one click puts the passage in the composer as a verbatim blockquote attributed to the reply, removable without touching the question you typed, and it is sent as part of the question. On an empty draft `↑` recalls the message you sent last — again for the one before it — and `↓` walks forward and finally restores the draft you were typing; inside a multi-line draft the arrows keep their native caret behavior. |
| **Finding card** | The outcome selected on the landscape opens as a detail card: its score, the objective it advances, and the two results behind that finding. On the detail card only — list cards leave them out — **Ways to fix this (N)** lists each fix with its effort and rationale, and **View customer quotes & session data (N)** lists the customer words with the source each came from. Neither has a backend yet (#741), so both controls carry an amber **Simulated** label before they are pressed and name the stub in one caption line inside; the count is the canvas's real evidence count and is absent — never estimated — when the canvas reports no provenance. Both capabilities are registered as unavailable, so Settings and `/status` name the missing backends. |
| **Command palette** | `Cmd/Ctrl`+`K` opens the same overlay from the thread, a lens, Settings, and Customize. Recent threads are listed under **Threads** (up to six) as soon as it opens, matched by title; the thread already on the mainstage is marked **Current thread**, and choosing it keeps you where you are so its running reply is not stopped. Typing filters the thread rows, the slash-command index, the panel destinations, and conversation titles (up to eight matches under **Conversations**); choosing a conversation opens that thread. `ArrowUp`/`ArrowDown` move the active item, `Enter` opens an enabled one, and `Escape` closes it and returns focus to whatever had it. Command destinations (help, new, start, jobs, status, impact) stay listed but disabled with the reason while the conversation stage is not mounted, so the palette never runs a command against a canvas the person cannot see. It never sends a message to the model and never touches the composer draft. |
| **Regions** | Three regions, one direction. The **drawer** (left) holds what you are working on, the **mainstage** (middle) holds the work itself — the conversation, or one primary workspace view opened full width by `openStageView(panel)` — and the **right region** holds exactly one detail at a time. `openDetail(panel, subject?)` is the only way into the right region and it is reached from a mainstage element that offers it, so deeper is right and backing out is left; the top bar's settings, health, and version controls may open it directly because the bar is the system region, not a navigation region. Opening a detail closes nothing else, and no state exists in which two regions show the same subject: **Side-by-side** moves the stage's view into the right region, and **Open in center stage** moves a right-region view back into the stage. The contract is declared once in `src/state/regions.ts`. |
| **Bar** | The only persistent chrome: home, **New thread**, catch-up, live model status, **Customize**, and settings. **New thread** shows its words above 720px and is named *Start a new thread* at every width; it is switched off with the reason *This thread is already new.* when there is nothing to leave, asks — *A reply is still coming. Stop it and start a new thread?* — only while a reply is in flight, and otherwise gives the thread back for ten seconds through **Undo** on the toast. Starting one creates no conversation until the first message, and moves nothing on the canvas.  Home starts a new thread (clears the transcript, closes any open surface, returns to the empty stage), with the same mid-stream confirmation and ten-second Undo as the New thread control. The drawer's recent conversations group by day and render through the vendored `threadlist-sidebar` item presentation (`src/vendor/components/assistant/threadlist-sidebar.tsx`, #997): the row frame and title come from the assistant-ui Element, while the title text, the time-and-turns line, the active state and the rename/delete controls are handed in as props, so the drawer's store stays the one authority on ordering and focus. |
| **Home control** | The drawer's home button carries Odi at 32 px instead of a house glyph, still named *Living Studio, go to home* and still the only home control (the top bar keeps its own). The mascot is decoration (`aria-hidden`) and reacts once, silently, to real work — the first non-sample score, a score crossing above 10, or the first completed job map — with one finite pass from the existing motion tokens. It never plays on load, navigation, or a timer, never repeats on an unchanged canvas, and shows the still mark under `prefers-reduced-motion`. |
| **Customize** | The one place to manage connectors. It replaces the conversation while open (the bar stays, so leaving is one gesture) and shows three bands: what is installed, read from the same `connectors.json` the CLI uses; a handful of curated picks as non-gating examples; and the marketplace, populated from the trusted vendor registry so a listing can be added by id. Capability areas filter the shelf, a listing that needs a token names its environment variable and stores nothing, a listing that cannot be installed says why, and an unreachable marketplace is reported rather than shown as an empty list. A studio with nothing installed suggests a connector when one would help; dismissing the suggestion keeps it dismissed. |
| **Settings** | Five named sections behind a left-hand index — **Model**, **Connections**, **Data**, **Updates**, **About** — not one long scroll. The index is the only door to a section, and the open one is marked and remembered per browser, so reopening Settings lands where you left off; an id that is no longer a section falls back to Model. The blocks are the ones that used to sit in one column: Model holds the endpoint, key, and model; Connections holds the studio bridge, the service status rows, the capabilities table, the connector list, and the preset catalog; Data holds your context, your name, and the actions that start fresh or sync the canvas; Updates holds the update row, the tour replay, and the install prompt; About holds the build facts, the diagnostics export, and the essay about how the studio works. Each service's status is stated once, and a section is never hidden because the sidecar is down — Connections says what still works without it. |
| **Rail** | Above the conversation, and only once the thread has produced something: `Records · N`, `Where to focus · N`, `Steps in the job · N`, `Who this is for · N`, `What customers said · N`, `What I know · N`. The names are the plain-language destinations from #637; the panel ids, the slash commands and the older search keywords stay as they were, so nothing a person already learned stops working. Every item is derived from the canvas and the memory, so the strip is a record of the work rather than a fixed menu. |
| **Lens** | A primary workspace view opens full width in the center stage, where the transcript was, with **Back to conversation** and **Side-by-side** controls; **Side-by-side** docks it into the right region beside the thread, and **Open in center stage** promotes it back. A docked view becomes a full-height sheet on narrow screens. While a view is docked the transcript and the composer stay on screen and stay usable; `Esc` closes a right-region detail before the stage, and **Close**, **Back to conversation**, or the rail chip closes the view. Its header says where you are — the conversation's name, then the view (*Pricing research › Where to focus*) — and lists the view's siblings as a chip row with the same counts the rail shows, the open one marked current, so switching views never means hunting the rail. The docked header also names the detail and, when a real step backs it, its place in the job above the title — *Step 2 of 4 • Locate* — with **Expand**/restore and **Close** beside it; the width the person last chose comes back on the next open; double-clicking the divider resets a docked view to 480 px, and `Cmd/Ctrl`+`[` / `]` cycle workspace views while one is docked. Closing a docked view puts focus back on the chip that opened it, so `Esc` never drops the caret into the composer behind it — that only happens when nothing else is open. Every view ends in one sentence that re-enters the conversation — *Ask which to chase*, *Walk me through the job*, *Weigh the evidence* — so leaving a view is never a return to a menu. Settings and catch-up use the same view. In the Records view a row is a button: it opens that one record below the tables with every field the store holds, its id behind **Copy id**, and each parent that exists as a filter that narrows the tables without leaving the view. Where the store knows nothing it says so — `—` for an absent value, `unscored` for an outcome with no score, and the plain line *This record stores only the fields above — no author and no timestamp.* |
| **Desktop shortcuts** | The desktop shell is keyboard-first. `Cmd/Ctrl`+`K` opens the command palette (also the bar's **Jump to…** pill), `Cmd/Ctrl`+`Shift`+`F` opens Search everything, `Cmd/Ctrl`+`B` and `Cmd/Ctrl`+`.` toggle the navigation and detail drawers, `Cmd/Ctrl`+`,` opens Settings, `Cmd/Ctrl`+`Shift`+`O` starts a new thread when not streaming, `Cmd/Ctrl`+`F` finds in the conversation, `Cmd/Ctrl`+`/` or `?` outside a field shows the keyboard shortcuts dialog, and `Cmd/Ctrl`+`Shift`+`\` toggles focus mode, which hides and then restores the drawers and detail. The dialog is also in the Studio menu, lists Navigation, Conversation, and Workspace keys with platform-aware labels (⌘ on macOS), and uses the shared Dialog for focus trap and restore. The conversation list filters by title as you type, clears with Escape, and says *No matching conversations.* when empty. |

### Study waves

The study inspector reads one wave at a time: the wave's stored fields, the outcomes whose `study_id` names it, and the evidence linked to those outcomes. Its activity timeline lists only what the store recorded — the wave's own opened and closed markers plus the signals whose subject is one of those outcomes or an item of that evidence, oldest first with equal timestamps broken by signal id. That list is read by subject, not from the newest page of the whole feed, so a wave whose signals are older than that page still shows its history. A step the system does not record is absent rather than guessed; when no signal names the wave's outcomes or evidence, the timeline says *No signal history recorded for this wave.* instead of inventing events, a pending read says *Loading signal history…*, a read that reaches the 1,000-signal subject ceiling says history may be incomplete, and a read that failed says *Signal history could not be read.* rather than claiming nothing was recorded.

Replies render Markdown (headings, lists, emphasis, inline and fenced code;
fenced code blocks carry a header with the language and a copy control).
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

Choosing a destination remembers it: the last eight live in
`localStorage["studio.palette.recents"]`, newest first, and an empty query leads
with them before the full index. A stored id that no longer names a destination
is dropped rather than shown. On a narrow screen the palette is a full-height
sheet, and **Commands** in the navigation opens it with `/` already typed — an
unsent draft is kept and comes back when `Esc` closes the palette.

| Command | Effect |
|---|---|
| `/help` | Every command, as a notice in the transcript |
| `/start` | Resume the context conversation |
| `/new` | New conversation |
| `/home` | Return to the empty stage |
| `/jobs` | Job summary, then the job map |
| `/landscape`, `/jobmap`, `/segments`, `/evidence`, `/records`, `/dashboard`, `/settings` | Open that view in the center stage |
| `/brief` | Open the decision brief — the document a review reads, ready to download or print |
| `/impact`, `/capture` | Start the conversation that produces the card. `/capture` falls back to the offline form when no model answers. |
| `/interview` | Import the attached transcript as an interview and its quotes |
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

### First wins, once each

The studio already measures firsts in its funnel, but it never said so out
loud. `lib/firstWins.ts` turns the first customer words, the first scored
outcome, the first complete job map (all eight Universal Job Map phases), and
the first saved decision brief into one calm line each — rendered through the
existing toast surface, announced once per workspace, and never replayed after
a reload. The seen set lives in `localStorage["studio.firsts"]` (versioned,
defensively parsed); sample rows never count, and an unscored outcome does not
count as scored. It is local only: no network call, no new dependency, no
backend change.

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
  all. While that board is the browser's — `canvas.source === "browser"`, the
  one value `isBrowserCanvas` accepts, since the sidecar's own repository says
  `local` and `provenance.kind` says *live* for both — the receipt for a job, a
  step, an outcome, and the first-run context ends with **Saved in this
  browser.** "Saved" alone would promise a server that is not there, and the
  next machine would look like it lost their work.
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
- A capture made while a sync target is configured but unreachable is queued
  rather than refused (a browser-only session latched to the `local` data port
  has no sync target and writes directly to the local store with no pending
  queue). `apps/studio/src/bff/capture.ts` narrows the same outbox to `outcome`
  create records and mints the record id at capture time.
  `apps/studio/src/lib/useCaptureQueue.ts` replays the queue when the app loads,
  when the browser reconnects, and when a probe reports the sidecar reachable
  again — the sidecar can return while the browser's own connection never
  changed. `POST /api/outcomes` records each committed outcome against the
  replay's `Idempotency-Key` (one `outcome_idempotency` row in the studio
  database) and returns that same outcome to every later replay, so a sidecar
  response lost on the wire cannot become a second record. The composer's badge
  counts what is still waiting (`queue-badge`), and a capture the sidecar
  refused stays in the store as `failed` and is surfaced in the capture form
  with edit-and-retry (which retains the failed entry until the replacement
  saves) and discard actions rather than dropped. Submitting tries the sidecar
  first with the capture's `Idempotency-Key` (disabling submit while the
  request is in flight) and falls back to the local store and outbox on
  transport failure.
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

### What works here

One quiet pill in the bar answers the question the failure banners used to make
the person ask: *is this tab going to keep working?* It says **What works
here** and nothing else — the answer lives in the popover it opens, and the label
never changes with state, so the control is always the same gesture.

The popover lists every capability the registry models, one row each, with a
single word: **Works here** for the device capabilities (local canvas data,
local memory, and deterministic assistant); **Needs the local service** for the
sidecar group (connectors, MCP, import, and model proxy); **Needs a model** for
the model group (configured endpoint and browser built-in); and **Unknown — not
checked yet** for anything a probe has not settled. The words follow the
registry's `capabilityGroup` (#517), so a capability cannot drift into a second
vocabulary. A probe that ran and failed is also unknown — the honest
answer is *we checked and do not know*, not *works here*. Each row carries the
description from `apps/studio/src/bff/capabilities/registry.ts` and the reason
the probe gave when it had one. The wording is one exported function,
`describeCapabilities`, so the bar, the popover, and any future surface cannot
drift into a second vocabulary.

The footer offers **Start the local service** when a sidecar probe failed,
**Recheck** otherwise, and **Open Settings** either way. Start closes the
popover and opens Setup; Recheck probes again without closing the popover; Open
Settings closes it and opens the Settings panel. The popover opens in the shared
dialog primitive: it traps Tab, closes on Escape, returns focus to the pill,
and its title is announced once.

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
  was talking to. It says what still works: the assistant answers from this
  browser, and every capture is saved here; live MCP data is what waits for the
  sidecar. It offers **Recheck** and **Start the sidecar**, is dismissible for
  the session, and clears itself the moment the sidecar answers. A studio that
  never had one raises nothing.
- **No model is not an error.** Without a model the studio still opens, still
  reads and writes your canvas, and still answers — the turn is carried by the
  browser and labelled for what it is. So no strip announces it: the capability
  control is where you read what works here, and a blocked action explains itself
  on the control you tried.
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

### One list of what this device can do

The nine capabilities the Studio reports — local data, local memory, the
deterministic assistant, the browser model, a configured endpoint, and the four
sidecar rows — are described in one data-only catalog,
`apps/studio/src/bff/capabilities/catalog.ts`. It imports nothing and touches no
DOM, so Wrangler bundles the same module into the hosted Worker
(`infra/cloudflare/worker.ts`). Adding an id in one host and not the other fails a
test (`tests/test_worker_capability_catalog.py`), which is the point: a
capability can no longer be added in the SPA alone.

The catalog owns ids, labels, descriptions, and the group each belongs to
(`device`, `model`, `sidecar`), the same grouping the rest of the Studio uses
(#517: **On this device**, **Needs a model**, **Needs the sidecar**). It never
decides availability. Each host probes
and answers with one of four states:

| State | Meaning | Rendered as |
|---|---|---|
| `available` | Ready now, on this device. | **available** |
| `downloadable` | Present but not ready — the browser offers a model it has not downloaded. | **needs setup** |
| `unknown` | Configured, but no probe has proven it answers. | **configured, not checked** |
| `unavailable` | Not reachable, with a reason. | **unavailable** |

`downloadable` is a setup state, not an available one. It never renders as
available and never starts a session; `capabilityGate` blocks on anything that is
neither `available` nor `unknown`, so a downloadable browser model cannot be
mistaken for a working one, while an unproven endpoint stays a wait rather than a
refusal (#515).

The browser model is probed through its real API. The shared `probeBrowserModel`
in `apps/studio/src/bff/chat/browserModel.ts` reuses the same `LanguageModel` /
`ai.languageModel` detection the chat router uses, resolves the modern global
first, then the legacy one, and maps
`availability()` values: `available`/`readily` become `available`;
`downloadable`/`after-download`/`downloading` become `downloadable`; anything
unknown, missing, or throwing becomes `unavailable` with a reason. A `navigator.gpu`
without a model names WebGPU and claims no model, rather than inferring one.

Each sidecar row is probed on its own route, and a probe that cannot answer is
`unavailable`: `sidecar-llm` and `sidecar-import` read the capability manifest,
`sidecar-connectors` asks `/api/connectors`, and `sidecar-mcp` posts the
configured URL to `/api/health/mcp` and reads the body's `reachable`, because a
bare 200 proves the sidecar answered, not that the MCP server did (#515). A
configured endpoint is reported as `unknown` until the page and the endpoint
share a side, and a host policy that refuses it is explained before the first
call fails (#1295).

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

### When the browser is out of space

A full disk is its own condition, not a generic failure. The browser refuses a
write with a `QuotaExceededError` (Firefox says `NS_ERROR_DOM_QUOTA_REACHED`),
which would otherwise surface as "something went wrong" and a retry that can
never succeed. Instead the store catches it at the boundary, throws one
`StorageFullError`, and pauses every later write before it reaches IndexedDB.
Reads are untouched, so everything already captured stays on screen and stays
exportable. One strip says **"This browser is out of space for this site. Your
existing work is safe — export it, or free space and try again."** and its only
action is **Export**, which downloads the whole workspace as one JSON file. The
pause is never cleared by deleting a cache or by retrying on a timer; it clears
when the person frees space or takes the work with them.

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

The Universal Job Map opens with a **proof trail**: four beats derived from the
records the job actually holds — *Customer words* (an evidence record linked to
one of its outcomes), *Outcomes* (at least one outcome), *Scored* (at least one
outcome with a stored opportunity score), and *Brief* (a decision brief with a
scored, non-sample opportunity). It is recomputed on every render and stored
nowhere; the count reads *N of 4 beats have records*, and the first incomplete
beat offers one next action that opens the panel owning it. A sample canvas shows
a **Sample** chip and counts none of its rows as the person's progress. The
derivation is `apps/studio/src/lib/proofTrail.ts` and the component is
`apps/studio/src/components/canvas/ProofTrail.tsx`; a beat that completes while
the map is mounted gets one shared pop, and nothing animates on a fresh mount.

The score is edited where it is read. **Adjust scores** on the card opens a
score panel (`ScorePopover`) that holds the two assumptions — importance and
satisfaction — as a slider and a number each, prints the arithmetic live as
`importance + gap = opportunity` with the underserved verdict, and saves both in
one `updateOutcome`. The stored score is shown beside the draft, and when it no
longer matches the inputs it was made from the panel says so and offers
**Recompute**; it never repairs the record on its own.

When a save carries the stored score from `10` or below to above `10`, the
panel marks the moment once: the verdict settles into "**Crossed 10 —
underserved**" beside the score with a one-shot spring pop, and a factual
sentence — "This outcome now scores above 10 on the importance and satisfaction
you recorded." — stays for the rest of the dialog's open time. A save that does
not cross never replays it, a downward move shows no motion and no negative
copy, and read-only explain panels never show the crossing state.

A score that was computed also says how well it is backed. The card and the
landscape's **Backed by** column read one derived helper, `scoreConfidence`, over
the `claim_check` behind the score and the evidence records linked to it, and
name one of three levels: **Verified** when every asked question was answered,
**Partly verified** when answers exist but a question was skipped, and
**Hypothesis** when there is no check or no answer — with a one-line basis
(answered count, quote count, and the distinct sources). No confidence number is
invented: the level is a function of records the store already holds, and a bare
number with nothing behind it says so rather than borrowing a measured claim's
look. The badge also carries a three-step evidence ladder — the current level
filled, earlier rungs solid, later rungs hollow — and a line under it names the
one next rung with the real answer and skip counts. On the card the indicator is
itself the control that reveals the linked quotes, through the same reveal path
the **Evidence** button drives.

Scoring itself is a two-turn act, not one, in a Studio conversation. Before an
outcome carries an importance or satisfaction, the agent calls `prepare_score`
with the job id, the statement, the two numbers it proposes, and three to five
questions —
at least one about what the customer does today and what that costs. The
sidecar streams the open plan as a `score_plan` event and records nothing yet;
the thread renders it as a card showing the statement, the proposed numbers as
**not recorded**, the questions, and the expiry. The person answers or skips
with a reason, which posts to `POST /api/score-plans/{id}`. Only a resolved plan
lets the write through: the sidecar refuses a scored `add_outcome` that has no
resolved plan for that statement and job, streaming the refusal as a
`score_gate` event and a three-question fallback plan if no plan is open, and it
writes the plan's basis as the `claim_check`, ignoring any the model supplied. A scored `update_outcome` is refused too,
because it cannot carry a basis; score changes to an existing outcome are
outside this flow. A plan expires after 24 hours, after which the person is
asked again rather than a stale answer being reused. By-hand `POST /api/outcomes`,
the CLI, and direct MCP use stay ungated and record `manual_claim_check()` or
their supplied check.

#### A transcript becomes an interview

The command line already turns a transcript file into an interview and its
quotes. The thread reaches the same importer: attach a transcript, type
`/interview`, and the composer's attachment goes to
`POST /api/interviews/import` — never to a chat turn. The route calls the same
shared importer `odi interviews import` calls, so the browser never re-sniffs
the format; a `.vtt`, an `.srt`, and an extensionless paste land as the same
interview the CLI would produce. The same WebVTT yields the same ordered quote
text, speakers, and times whichever surface asked for it.

The command reads the attachment's **full** text rather than the model's
excerpt, because an interview must not be truncated. It refuses, with the reason
in the thread, when nothing is attached, when more than one file is attached,
when the file is an image, or when its text cannot be read. A malformed
transcript is refused by the importer before anything is written, so a failure
names the file and the parser's line and leaves no partial interview behind. A
second `/interview` while the first is still importing cannot import twice.

#### Provenance travels with the number

An opportunity score nobody can trace is an opinion with a decimal point. Every
outcome a person accepts from a candidate carries at least one `Evidence` row
whose `content` is the quote **verbatim** — never paraphrased or summarised —
with `source_kind: "interview"` and the interview title as `source_name`. The
`raw` payload holds `{interview_id, quote_id}` so the row can point back at the
sentence it came from.

The outcome detail card and the landscape row show a **source count**, and that
count is the length of `list_evidence(outcome_id=...)`, read live through
`GET /api/outcomes/{id}/evidence`. It is never a stored counter: a
denormalised count is a second truth that can drift from the records it claims
to summarise. Opening the count lists each source with the quote beside it.

Deleting an interview **keeps** the evidence. The quote text and the interview
title stay readable, and only `raw["quote_id"]` is nulled, because the quote it
named is gone; `raw["interview_id"]` stays as an unavailable historical id. The
`INTERVIEW_DELETED` event records which evidence rows were changed
(`cascaded_evidence_ids`), so a replay reproduces the nulled link rather than
resurrecting it. A decision made from a quote must outlive the transcript, and
the dangling link is the honest representation of that.

The evidence row carries no speaker or date of its own. Once the interview is
deleted those stay **visibly unknown**; the studio does not invent attribution
from a record that is gone. The three states — no evidence, an unknown outcome,
and a failed fetch — are distinct: an empty outcome says *nothing yet*, an
unknown id is a not-found error, and a failed read says so without rendering as
empty.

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
| **Resume** | The SSE reader is a real parser (`api/sse.ts`): CRLF, CR, and LF lines, multi-line `data:` joined with `\n`, comments, `id:`/`retry:` tracking, `[DONE]`, a flush at end of stream, and a 1 MiB guard on unterminated frames. A sidecar turn also lands in a per-assistant buffer (`GET /api/chat/streams/{assistant_id}`): every frame carries `id: {assistant_id}:{seq}` and the first carries `retry: 1500`, so when the socket drops mid-answer the client waits the server's retry delay, replays from `Last-Event-ID`, and the turn completes exactly once — already-applied sequence numbers are ignored. Deliberate Stop calls `POST /api/chat/streams/{assistant_id}/cancel` to cancel the server task while leaving passive socket drops resumable. The buffer is in-process only, kept 512 KiB / 120 s past the terminal frame; an unknown or expired id answers one honest *no longer resumable* error frame, and the browser BFF fallback runs only when no resumable sidecar stream was ever seen. When automatic replay gives up, the partial answer stays in the transcript with its last event id and the failure panel offers **Resume** instead of **Retry**: one GET replayed from `Last-Event-ID` continues the same reply — same message, no duplicated text, no second question — and a second failure keeps the accumulated answer and drops the control. A stream that carries no frame ids (the browser BFF) has no resume point, so no Resume control appears. |
| **Reasoning** | `reasoning` frames render in a disclosure that starts open while the model is thinking, then reads *Thought for Ns* and can be reopened. Never persisted, never counted as the answer. |
| **Work** | What a turn did folds into one row: *Working… · 3 calls* while it runs, then *Worked for 12s · 3 calls*, closed and reopenable. Opening it is the turn's own record, not a paraphrase — the same reasoning disclosure and trace chips, in the order they arrived. A turn the browser did not watch from the start shows its calls with no duration. |
| **Tools** | Each MCP call is a trace chip with its status and a short preview of what came back. |
| **Approval** | A writing tool (`add_`, `create_`, `update_`, `delete_`, `ingest_`, `remove_`) pauses the turn until you answer **Allow** or **Don't allow**. The card names the action, not the tool: one sentence of consequence (*This creates a job.*) from the pure map in `assistant/consequence.ts`, the model's arguments as a key/value list that scrolls past six rows with the raw JSON behind a **Raw arguments** disclosure, and — after **Don't allow** — an optional reason (280 characters) that travels with the refusal so the model can propose something else. A decline is a tool result, not an error. The ask is never folded into the work row — a question is not history. |
| **Sources** | Every tool call that returned data emits a `source`, titled with the tool and a preview. Provenance is what the turn actually read; a citation is never invented. |
| **Claims** | Each declarative sentence ends with an evidence marker, and the reply arrives with a validated claim list. A chip names the source and the record (`Gong · Call with Acme`), never the tool; `Hypothesis` tags an ungrounded guess; an unmarked sentence keeps its place with a dotted underline and the accessible name *Uncited claim*. A chip opens that row in the Evidence lens, and Escape returns focus to the chip. Claims are stored with the turn, so they survive a reload; a record deleted later keeps its snapshot label and stops being a link. A seeded demo reply labels its chips **Sample** and does not count as cited. |
| **Attachments** | Attach from the paperclip, by dropping files on the composer, or by pasting a screenshot. The composer describes accepted text-like files (`.md`, `.mdx`, `.json`, `.csv`, `.yaml`, `.yml`, `.log`, `text/*`), Word documents (`.docx`, at most 25 MB), PDFs (`.pdf`, at most 25 MB), and images (PNG/JPEG/WebP/GIF, at most 5 MB); a drop or paste of anything else is refused with the reason, and a legacy `.doc` is refused with the sentence that says to save it as `.docx` or `.txt`. A turn carries at most five attachments, counting text and images together; a sixth is refused, naming the file and the limit, before the turn is sent. Chips show a name, size, an image preview, a state word that names what the row is doing (**Reading**, **Ready**, **Refused**, **Failed**), and a remove control. A file that is accepted by name but whose bytes never become content — an interrupted read, a `.docx` that will not unpack, a `.pdf` whose text layer is missing or locked — is reported before the turn is sent: the chip keeps its name, says why (a scanned PDF names the missing text layer, an encrypted one names the password), shows a **Retry** control that re-runs extraction for that file alone, and send stays disabled while any row is still reading or could not be read — until that chip is retried successfully or removed — leaving the draft and every other attachment in place. Text is extracted in the browser — `.docx` through mammoth's raw-text reader, never its HTML converter, and `.pdf` through `pdfjs-dist`'s text layer, with each page marked `[page N]` — and the per-file limit is 20,000 characters: a text-like file longer than that is refused, not silently shortened, with the chip naming the file and the limit (a `.docx` or `.pdf` over the cap has its cut announced in the extracted text instead, a PDF dropping whole pages so no sentence stops mid-thought). Nothing is stored server-side. |
| **Model** | The hint row's picker asks the sidecar (`POST /api/models`) which ids the configured backend serves, keeps the configured model selectable even when the backend omits it, and saves the choice through `saveSettings`, so Settings and the composer never disagree. An unreachable or empty backend is explained in the menu rather than shown as an empty list. |
| **Branching** | **Edit** a user turn or **Regenerate** a reply and both versions are kept as siblings. **Alternative 2 of 3** with `‹`/`›` steps between them, and the visible branch is saved as the conversation's `head_id`, so a reload reopens the branch you were reading. |
| **Resume** | The active conversation id is remembered in browser storage, the local IndexedDB fallback, and the sidecar's local SQLite preferences. Browser and Tauri clients using the same sidecar reopen that thread and its visible branch; if it was deleted, the Studio silently opens the latest conversation. |
| **Suggestions** | The empty-stage pills are chosen from the canvas and handed to the runtime as suggestion prompts. |
| **Focus** | Select a job, step, desired outcome, or evidence record and the turn carries *which* one — kind and id, never the words. The sidecar re-reads that record from its own store before the model hears a sentence about it, and adds nothing for an id it does not hold. The composer admits this with a quiet **Looking at: …** chip that opens the record when pressed and can be dismissed; it renders only when the canvas can name the selection, so it cannot claim a record that is not there. |
| **Generative UI** | A validated `UiNode` travels as an assistant-ui **data part** (`data-odi-surface`) and renders through the same `UiRenderer`. The catalog stays ours and server-validated. |
| **Dictation** | Where the shell supports speech recognition, the composer shows a microphone: it turns speech into text, marks the interim transcript as *Listening*, and commits one final sentence to the input. It never sends by itself, no audio leaves the browser, and nothing is stored. In a shell without the API — notably parts of Tauri's WebKit webview — there is no microphone at all. No fallback provider and no realtime voice. |
| **Capture a quote (phone)** | On a phone the bottom bar carries **Capture**, a one-tap sheet (`apps/studio/src/components/mobile/CaptureSheet.tsx`, #579) that turns a quote into evidence without the desktop form: say it with the same speech recognition the composer gates on, or type it, review the editable transcript, then file it against an outcome or unattached. The filed record names its source as `spoken capture`; no audio is ever created or stored, because recognition yields text only. A shell without recognition offers typing with one plain sentence instead of a dead microphone, and closing a sheet that holds text asks before it discards it. There is no server transcription endpoint — the browser does the recognition. |
| **Queue** | A follow-up sent while an answer still streams does not hit a wall: it joins a quiet lane above the composer and runs in the order it was sent once the live turn settles. Each row offers **Run now** — it jumps ahead of the other waiting follow-ups — and a remove that drops only that message. Stop stops the live turn and the lane waits for the next send; it never clears the queue. The lane is in-memory and dies with the page, and the sidecar still sees exactly one SSE turn at a time — the queue sequences, it never parallelises. |
| **Read aloud** | A settled reply with prose offers **Read aloud** beside Copy, and becomes **Stop reading** while it speaks. Starting another reply stops the first; **Stop reading**, Escape inside the thread, and leaving the conversation end it. The runtime is given a `WebSpeechSynthesisAdapter` only where the shell has `speechSynthesis`, so the control is absent rather than broken. A streaming reply is never spoken, and speech is never persisted. |
| **Interview** | Three to five structured questions arrive as an **interview card** (`InterviewCard`): a short statement with the outcome format hint, a free-text answer, and a scale with a visible value and keyboard steps. Each question is a labelled group; a required one is marked and enforced on submit, and an empty required answer is refused with one plain sentence rather than a silent no-op. The card is presentation only — it takes the questions, the answers, and a submit callback as props and never reads the canvas or the sidecar. The conductor (`apps/studio/src/assistant/interview/conductor.ts`, #397) owns the work behind it: a pure reducer walks `idle → asking → collecting → submitting → done`, validates the required answers before it submits, and creates the records in order through the existing `createJob`/`addOutcome`/`addEvidence` actions — a failure stops the run and names the step that failed, leaving what already succeeded in place. Once the records are created, the card collapses into the record of the interview (#400): one line, `Answered · 3 of 3 · 2 outcomes, 1 evidence`, whose counts come from the records the store confirmed rather than from how many questions were answered. Expanding it shows each question with the answer given and a link to every outcome the answers created, routed through the existing focus action. An unfinished interview stays live and answerable, and a failed submission keeps the card with `Not saved — <reason>` on screen instead of a summary that claims a write that never happened. |

#### What the runtime gives us, and what we did not take

The full coverage ledger — every assistant-ui capability and its one honest
state — lives in `docs/assistant-ui-ledger/` ([The assistant-ui ledger](assistant-ui-ledger.md)),
and this projection is generated from those files at site build time (or via
`uv run python scripts/assistant_ui_ledger.py --projection`). What follows is
everything a person can use today (Adopted) plus what is used narrower than the
library offers (Partial). A row is Adopted only when a test proves a person can
use it, the named file exists, and the Delivered column cites the issue or PR
that landed it.

<!-- BUILD_TIME: living-studio-projection -->

#### Where the bridge lives

| File | Role |
|---|---|
| `apps/studio/src/assistant/convert.ts` | The only mapping between `ChatMessage`/`ChatPart` and assistant-ui parts, in both directions. Pure, and tested without a runtime. |
| `apps/studio/src/assistant/StudioRuntime.tsx` | `useExternalStoreRuntime`: `onNew`, `onEdit`, `onReload`, `onCancel`, `setMessages`, `onRespondToToolApproval`, suggestions, attachments. |
| `apps/studio/src/assistant/attachments.ts` | The attachment adapter and the browser-side text/image extraction. |
| `apps/studio/src/assistant/parts.tsx` | One renderer per part: text, reasoning, tool (with its approval), source, file, generated surface, claims. |
| `apps/studio/src/assistant/claims.ts` | Hides claim markers (including one split across streamed chunks), cuts the reply so every chip lands after its own sentence, and counts citations without a seeded demo. The Markdown export reads a claim-bearing reply through this same parser, so the file cannot say something other than what the transcript showed. |
| `apps/studio/src/components/chat/Conversation.tsx` | `MessagePrimitive.GroupedParts` with the turn's work grouped, the branch picker, the action bar, and the in-place edit composer. |
| `apps/studio/src/components/chat/WorkBlock.tsx` | The work row itself: one line that counts the calls it holds, times only a run this browser watched, and opens on the turn's own record. |
| `apps/studio/src/assistant/pending.ts` | The calls a turn is actually waiting on — running, or holding an unanswered approval. Pure over `ChatPart`, and never a speculative "up next" list. |
| `apps/studio/src/components/chat/PendingCalls.tsx` | The pending strip below the last message: the calls in flight, with the store's own start time when it recorded one and no clock otherwise. |
| `apps/studio/src/components/chat/workGrouping.ts` | Which parts of a reply are one run of work — the thinking and the answered calls together, a pending approval never folded in. Pure over the runtime's parts, so it needs no browser to test. |
| `apps/studio/src/components/chat/ThreadComposer.tsx` | `ComposerPrimitive` plus the slash palette, connector chips, attachment drop/paste, and attachment-format/size guidance. |
| `apps/studio/src/components/chat/ModelPicker.tsx` | The composer's model listbox: opens the sidecar's `/api/models`, keeps the configured id selectable, and saves through Settings. |
| `apps/studio/src/components/settings/sections.ts` | The five named Settings sections as data — id, label, blurb — plus the storage that remembers the open one. |
| `apps/studio/src/components/settings/SavedField.tsx` | A field that saves when it is left, states **Saved** in its section, and refuses an unusable value beside itself with the reason. |
| `apps/studio/src/components/settings/sections.ts` | The five named Settings sections as data — id, label, blurb — plus the storage that remembers the open one. |
| `apps/studio/src/components/settings/sections/` | One module per Settings section — Context, Data, Model, Studio bridge, Updates, About, Install — each reading its own source and reporting its own loading and error state. |
| `apps/studio/src/components/settings/validation.ts` | What Settings accepts before it writes: a full http(s) URL, and a non-empty model name. |

The sidecar remains the source of truth for what happened. Its additions are
opt-in and additive: `reasoning`, `source`, and `approval` stream events;
`claims` on the terminal `message` frame and on every restored turn;
`attachments` and `approvals` on `/api/chat`; `GET
/api/conversations/{id}/tree`; `PATCH /api/conversations/{id}`; and `POST
/api/models`, which lists the configured backend's ids without raising when it
is offline. A client that sends none of these sees exactly the stream it saw
before, which is what the CLI and older clients do.

When a chat request enables approvals, the sidecar uses the MCP contract to
prompt for writes and unknown tools, while reads run without a prompt. The local
`remember` suggestion and `render_ui` remain ungated. This is not authentication
and does not gate direct CLI or MCP calls. See [Consent and approvals](architecture/consent.md).

The approval gate is per-process and single-user by design. `ApprovalRegistry`
waits on an `asyncio` future, `POST /api/approvals/{id}` answers it, and a
timeout (300 s) or a cancelled turn resolves as a declined write, so a turn can
never hang and a double click can never run a tool twice. That is the right size
for a loopback sidecar with one person at the keyboard; it is not a durable job
queue, and it is not pretending to be one.

#### Extending the conversation

A new kind of part is added in exactly two places — the mapping in `convert.ts`
and the component in `parts.tsx` — and then registered in the `components` map
in `Conversation.tsx`. Do not add a second message list, and never let an unknown
part reach the screen as JSON: the converter drops what it does not understand on
purpose, and `convert.test.ts` holds that line.

### What it remembers

The studio keeps a small, local, editable model of the person it is helping. It
is not a profile and not a transcript index; it is the handful of things that
change the next answer.

| Kind | What it captures |
|---|---|
| `career` | The PM's role, remit, and what success looks like for them |
| `opportunity` | The opportunity or bet currently in play |
| `business` | Goals, metrics, and commercial constraints |
| `stakeholder` | Who else matters and what they care about |
| `constraint` | Time, budget, policy, or technical limits |
| `evidence` | What has actually been heard or measured |
| `preference` | How the PM likes to work and be spoken to |

Each note is `suggested` or `confirmed`. Suggested notes appear first under
**What I know** with **Yes, that's right**, **That's not it**, and **Edit**;
confirmed notes can be edited or forgotten. The PM can also add a note by hand.
Nothing is silently promoted: the agent may propose, but the person decides.

A note may also name a **subject**: the job, step, outcome, or evidence it is
about (`subject_type` plus `subject_id`). The panel renders that as the record's
own words — its parent job, its id, and its title — and clicking it focuses the
record on the canvas. A note that names no subject says so, and one whose subject
is no longer on the canvas says that instead of showing a bare id. Repeating a
note with the same text and subject updates the existing row rather than adding a
duplicate. `GET /api/memory/observations` accepts `subject_type` and `subject_id`
to return only the notes about one record.

The agent writes notes through a `remember` tool during a normal reply. The
sidecar applies it, emits a `memory` SSE event, and the panel updates without a
refresh. Memory writes are best-effort — a database failure never turns a good
answer into an error. A turn can therefore finish without being remembered; when
that happens the sidecar logs one warning carrying the request id, the role, and
the exception class — never the words of the turn — instead of failing the reply.

Storage is a separate SQLite file from the ODI repository:
`~/.agentic-odi/studio.db`, overridable with `AGENTIC_ODI_STUDIO_DB`
(`:memory:` is supported and is what the tests use). The API is small:

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/memory/observations` | Everything the agent believes |
| `POST` | `/api/memory/observations` | Add a note by hand |
| `PATCH` | `/api/memory/observations/{id}` | Edit text, confidence, or status |
| `DELETE` | `/api/memory/observations/{id}` | Forget one note |
| `DELETE` | `/api/memory` | Forget all notes and conversations |
| `POST` | `/api/feedback` | Rate one reply helpful or not helpful |
| `GET` | `/api/conversations/{id}/feedback` | The verdicts stored for one thread |
| `GET` | `/api/feedback/summary` | Counts by verdict for the current month |
| `GET` | `/api/diagnostics` | App/runtime and database metadata/counts only; never config, database paths, or row contents |

**Rating a reply** is local-only: each reply's Helpful / Not helpful control
writes one verdict keyed by the reply's message id, so rating the same reply
again replaces the first verdict rather than stacking a second. The verdict
lives in the browser's own store and in the sidecar's `message_feedback` table
inside `~/.agentic-odi/studio.db`; it is never sent to the model or a vendor,
and **Forget everything** clears it. `turnsToMessages` carries the verdict back
onto the reply when a thread is reopened, so the rating survives a reload. The
summary counts stored rows only — an empty store reads zero, never a guess.

**Forget everything** is a two-step confirmation and also clears the visible
thread, because the server deletes the conversations behind it.

### The thread comes back

Conversations are stored beside the memory. On launch the SPA asks
`GET /api/conversations/latest`, restores that thread's user and assistant
turns, and continues with the same `conversation_id` on the next message. **New
conversation** starts a fresh one without touching the memory; **Forget
everything** removes both. The composer stays usable while the restore is in
flight, the hero is held back until boot has looked, so a reload with a stored
thread never paints home first, and a restore failure leaves the room empty with
one quiet line saying the thread could not be reopened.

### Scheduled work says what happened

The canvas can record background work to run on a schedule, and the schedule
panel lists each item with the outcome of its last run. A run that fails is
recorded as failed — never as completed — with the exception's type and message,
a consecutive-attempt count, and the time of the next attempt. The first failure
retries in two minutes, the second in four, and the delay is capped at thirty
minutes. After three consecutive failures the item stops being scheduled and is
marked **needs attention**, so a permanent failure does not retry forever. A run
that succeeds resets the counter and clears the error.

All of the timing arithmetic lives in `packages/core` (`run_scheduled_work`,
`retry_delay_minutes`); the panel only formats the values the record carries. A
turn with no outcome yet shows no run line rather than a plausible-looking
default.

### A morning briefing

The catch-up feed opens with **Since you were away**: the briefing the last
finished run left behind, at most four lines long, each saying what changed and
opening the record it names through the same open-record path the signal cards
use. A run that changed nothing says so instead of inventing a line, a rerun of
the same run replaces its own briefing rather than stacking a second, and
**Dismiss** hides that briefing in this browser only. The briefing is written by
`complete_scheduled_work` in `packages/core`, which a triggered run reaches; the
read route answers 204 only when no run has ever finished.

The history list is also where a thread gets its name. **More actions** on a row
opens one assistant-ui overflow menu for that row; **Rename** swaps the row into a
field holding the current name: Enter or leaving the field commits it, Escape puts
the old name back, and a blank name is refused without a request.
The name is stored with the conversation, so it survives a reload. Renaming never
opens the thread it renames and never touches the branch that was visible — a
name is not a reason to move the person off the reply they were reading.

### Printing and export

The bar has one **Export as Markdown** button (⌘⇧E / Ctrl+Shift+E), inert with
nothing to export. The file labels every
speaker, keeps the prose as Markdown, and writes each agent-composed surface as
a fenced JSON block, so a thread can be pasted into a doc or a ticket without
the reader needing the Studio. A reply that arrived with claims keeps them: each
sentence carries the distinction the transcript drew beside it — *Hypothesis*,
*Uncited*, or `Source · record name, record id` — the claim markers themselves
never print outside code, and the labels state what the turn read when it was
written rather than promising that the record is still there.

**The records lens exports itself.** Its **Export CSV** button writes `records.csv`
with the same sections, labels, and column order the lens shows on screen, so the
store opens in a spreadsheet instead of a screenshot. An outcome with no score exports
the same `Not scored` label the lens prints, never a number, and the button is
disabled while the store is empty. Export only — nothing here reads a file back in.

**Diagnostics are separate from conversation export.** Settings → About →
Diagnostics builds a local, opt-in bundle, then shows the exact pretty-printed
JSON, byte count, and Included / Never included lists before Copy or Save. Capture
rings live only in memory after the person presses the button and are cleared on
reload. The bundle contains app version/build/platform/theme, sanitized sidecar
configuration and metadata, capabilities, redacted error/console entries, and
turn frame counts/timing; it never includes messages, observations, brief,
theses, attachments, or canvas entities. Secrets, email addresses, bearer tokens,
URL credentials and query strings are redacted, and file paths become basenames.
It still exports while the sidecar is stopped; nothing is uploaded.

Printing (`Cmd`/`Ctrl`+`P`) lays the open conversation out for A4: the bar,
rail, composer, and floating chrome are hidden, the palette switches to paper,
and cards stay whole instead of splitting across sheets. An open lens prints
below the thread instead of being clipped off-screen. The records lens prints as
tables: section headings and column headers repeat on every sheet, a row is never
split across one, and **Export CSV** and the "showing first 200" notice are dropped.

### Sharing one artifact

Sometimes the work has to leave the room without the room going with it. The
sidecar mints a **scoped, expiring, read-only share token** for exactly one
record — an outcome, a segment, or a strategy. `POST /api/share` returns the raw
token once; `DELETE /api/share/{id}` revokes it, effective immediately; and
`GET /api/share/{token}` returns the named artifact and its own evidence and
nothing else. `GET /api/share` lists the owner's links without their tokens.

The token is `odi_sh_` plus 32 random bytes, and only its SHA-256 hash is
stored, so a copy of the database is not a copy of the link. Expiry defaults to
7 days and never exceeds 30. A read never returns the workspace: not the canvas,
not a list, not the memory, not a conversation, and not a connector secret — an
evidence record travels without its raw payload. An unknown, expired, revoked,
or malformed token is the same `404`, so a probe learns nothing, and a read
records only `last_read_at` for the owner, never who read it. Nothing about a
link is writable: a non-`GET` on the shared path is `405`.

The link points at `AGENTIC_ODI_PUBLIC_BASE_URL` when it is set, and at
`http://127.0.0.1:8100` otherwise. It works only while this sidecar is running
and reachable by the reader; the read-only page that renders it is #550. No
accounts, no session, and no public write path exist here — the token is the
whole capability.
### The decision brief

A conversation is hard to hand to a review, so the Studio writes the document
instead: `/brief`, or **Export brief** in the opportunity landscape's header,
opens the brief in the center stage, full width. It is built in the browser from the
canvas — jobs, steps, outcomes, evidence, theses and the setup context — and not
by the model, so the same offline studio that scores an outcome can produce the
page a colleague reads. **Download .md**, **Print / PDF** and **Copy** all
serialize the one Markdown string the preview is rendering; what a person
approves is what leaves the app.

The document is eight sections in a fixed order: Provenance, Vision, The
decision, Top opportunities, Evidence, Dissent, Next evidence, Method. Every
number in it counts records rather than generating prose, and the Method line
states the score formula (`importance + max(importance - satisfaction, 0)`) so a
reader can check the ranking against the Outcome records. Unscored outcomes are
not opportunities and are not counted. Provenance is the part a reviewer is
entitled to: seeded demo rows are excluded from every count and the sheet carries
*Demo data. Nothing here comes from your research.* rather than quietly mixing
them in, and a canvas served from this device's cached copy says the snapshot may
be stale. Dissent is assembled from what argues against the bet — saved theses,
canvas warnings, evidence that belongs to no outcome — plus one optional field on
the sheet for the objection the studio could not know, which prints labelled
*author-supplied*. Next evidence names the thinnest of the top three and a
connector from the preset catalog that could fill it, or says plainly that no
matching source exists to connect. On an empty canvas the export action is
disabled and says why: nothing to brief yet.
The brief bar carries a small seal chip built only from the counts the brief already holds — scored outcomes, quotes from sources, dissent entries, author objections, and excluded sample rows — showing "Backed by ..." when at least one scored opportunity exists, and "Draft — no scored outcomes yet." otherwise; it settles once on a successful download or copy.

Print is the brief's own contract. While the print dialog is open the body
carries `brief-printing`, and the sheet's controls, the objection field, the
thread and the chrome all disappear — the PDF is the document, not a screenshot
of the app. What the print contract is not allowed to do is hide a paragraph:
`src/styles/print.test.ts` reads the stylesheet's `display: none` list and fails
if any of it reaches inside the document.

The brief is an artifact, so it is held to the same six structural rules as
every page the product emits — one title, no skipped heading level, named
tables with scoped headers, labelled or deliberately hidden images, no id used
twice. `src/test/a11y.test.tsx` runs axe over the rendered sheet, and
`src/components/brief/BriefLens.test.tsx` checks the structure of the document
itself, including that a quote containing `<script>` or `<h1>` prints as the
characters the person said. The rules live in `scripts/artifact_a11y.py`; what
passes them is a well-built document, not a certified one.

### Sharing a read-only artifact

A person can hand a teammate one artifact without handing over the workspace.
The landscape header carries a **Share** control; choosing a duration (7, 14, or
30 days) mints a link through the sidecar and shows it once, with a **Copy
link** button. The link is a capability, not a copy of the database: it opens a
read-only page that renders the landscape — or the vision — and its own
evidence, and nothing else.

The page lives at `/shared/:token`, and it is deliberately *not* the Studio with
its controls hidden. The route is decided before any provider mounts, so no
canvas fetch, rail, composer or sidecar configuration runs; the header names the
artifact and its expiry, and the only action is the browser's own print. An
expired, unknown or revoked token shows one sentence and no data; a guessed
artifact id renders nothing, because only the token is scoped.

The mint and read contract belongs to the sidecar's share store (#549): it mints
a link for one artifact, returns the scoped payload for a token, and revokes by
id. Until that store lands, a click reports the failure rather than promising a
link it did not make, and the sheet says when a link cannot be revoked.

| File | Role |
|---|---|
| `apps/studio/src/lib/share.ts` | The `/shared/:token` route reader and expiry wording. Pure and tested. |
| `apps/studio/src/components/SharedArtifact.tsx` | The read-only page: one artifact, its evidence, the expiry. |
| `apps/studio/src/components/Share{Action,Sheet}.tsx` | The landscape control and the dialog that mints a link, offers it to copy, and states revocability. |

## Rich responses


The copilot does not only talk. When a surface carries the evidence better than a
paragraph, the agent renders one **inline in the conversation**: a scored
outcome, a ranked opportunity board, the factual review case for a job, a
two-outcome comparison, the outcome roadmap derived from recorded decisions, a
before/after simulation of a bet, a customer quote with its lineage, the
eight-stage job map, the theme tree with
what each branch holds and its top score, an opportunity thesis, a decision record, the review of a past decision, a tracked bet, or a segment profile, a scoring pass, or the candidate review queue with each
proposal beside the sentence it came from.
Three properties keep this safe and cheap to extend:

- **The catalog is closed and owned by the SPA.**
  `apps/studio/src/ui/catalog.ts` declares nine primitives and fourteen cards, their
outcome, a ranked opportunity board, a before/after simulation of a bet, a
customer quote with its lineage, the eight-stage job map, the theme tree with
what each branch holds and its top score, an opportunity thesis,
a decision record, an outcome-based segment, the strategy it implies, or the
candidate review queue with each proposal beside the sentence it came from.
a decision record, an outcome-based segment, the strategy it implies, or a
finding with the number and the step behind it.
Three properties keep this safe and cheap to extend:

- **The catalog is closed and owned by the SPA.**
  `apps/studio/src/ui/catalog.ts` declares nine primitives and ten cards, their
  JSON Schema props, and the description the model reads. There is no HTML, no
  eval, and no third-party component in the path. Prose is rendered by the same
  `Markdown` component the transcript already used.
- **The sidecar is catalog-agnostic.** The SPA sends the catalog with each turn;
  the sidecar derives the `render_ui` tool schema from it, validates what comes
  back, and streams a `ui` SSE event. Invalid props return to the model as a tool
  result naming the exact violation, and the loop offers the tool again, so a
  fumbled prop is corrected in the same reply. A client that sends no catalog
  never sees the tool.
- **Cards are views, never actors.** An `intent` button is a string the agent
  receives as the user's next message — one authority, one audit trail. A
  `detail` button is the one exception: it opens the record the card names in the
  right region and sends nothing, so inspecting a finding never costs a turn.

A surface is one node tree, streamed as one event:

```json
{
  "type": "outcome-card",
  "props": {
    "id": "O-1",
    "statement": "Minimize the time it takes to propagate secrets across environments",
    "importance": 9,
    "satisfaction": 3
  }
}
```

The decision-review card closes the loop: a recorded decision re-examined against
today's numbers, one row per chosen outcome, each reading improved, degraded, no
change, no evidence, or orphaned. A missing measurement is `no evidence`, never
`no change`; an outcome that no longer exists is `orphaned`, never a crash. It is
the same projection `odi review show` renders.

The decision memo is the one-page case assembled on read from what is already
recorded: the decision, why now, the evidence with its citations, the options
rejected and why, what the chosen outcome is worth, how we will know it worked,
and what we still do not know. It writes nothing and invokes no model; a section
with nothing to say is omitted with a one-line reason, never placeholder prose
and never a zero. It is the same projection `odi decide memo` renders and the
MCP `render_memo` tool returns.

The memo can leave the app: `odi decide memo --format html --out memo.html`
writes a standalone, printable document that inlines its own paper CSS, escapes
hostile text and carries the export time and the store's schema version.
`--narrate` adds one labelled framing paragraph through the same narrator the
brief uses, with the same numeral guarantee; the default export stays
byte-identical to the factual memo. The `decision_memo` card shows the same
markdown and offers one keyboard-reachable download action, so a memo that was
read can also be signed.

The stakeholder message is that memo cut to a pasteable length: what we found,
what we are doing, what it is worth, the largest unknown, and a link, within a
channel's word budget. The largest unknown is never dropped for length, and
nothing is sent — it is the same projection `odi decide message` renders and the
MCP `render_stakeholder_message` tool returns.

The bet card is a recorded expectation: the hypothesis, the outcome it targets,
the baseline captured at creation, the target, and the date to look. The baseline
is stored at creation and never recomputed from the live score, so the starting
point cannot drift.

The segment-profile card is the strategy view: a segment's members, how many are
measured, and the underserved and overserved halves kept separate. An empty
segment reports zeroed counts; a segment with no scored outcome reports its ratio
as `not measured`, never `0`, and says why. It is the same projection
`odi segments profile` renders.

The roadmap card is the decision artifact, drawn: one row per outcome a
recorded decision chose, grouped by the quarter of its decision date, each row
naming its statement, baseline, target, and decision id. It is the same
derivation `odi roadmap show` renders, so the doc and the card cannot disagree
about a period. It always shows how many outcomes it left out and why — a
baseline nobody measured reads `not measured`, never `0`.

The opportunity thesis is the intent-first card: one opportunity with its
importance, satisfaction, the gap in plain words, the thesis itself, and the
smallest next move. It is the shape the agent reaches for when the PM is deciding
what to chase, rather than when they are inspecting a single score.

The scoring pass is the one card that writes. `odi score` walks twenty outcomes
at the keyboard; the `batch-scoring` card walks the same working set, in the same
ranked order, with the customer's sentence beside the number. It calls the same
`POST /outcomes/score-batch` endpoint, one item per write, so a click and a
keypress reach the same store and the same 1–10 bounds. Progress advances only
after the server reports a result: a refused write leaves the person on the same
outcome with the reason beside it, and `Undo` replays the previous pair through
the same endpoint — a prior `null`/`null` restores a truly unscored outcome
rather than writing a zero. This is the deliberate exception to "cards are views,
never actors": scoring is direct manipulation, and it is the same act the CLI
already performs.

An outcome score carries its sample and method: `score_method` is `estimate`,
`survey`, or `import`, and `importance_n` / `satisfaction_n` hold how many people
stand behind each dimension when known. Omitted counts stay unknown — the CLI and
the opportunity landscape render them as `est.`, never `n=0`, and show both
counts (`n=40/12 (survey)`) when the dimensions differ. An `estimate` claiming a
count above one is rejected before the write.

A recorded sample below the advisory threshold (`MIN_MEANINGFUL_N = 20`) is
flagged, not hidden. One shared read decides it — `evaluation.n_advisory` in the
core and `nAdvisory` in `lib/odi.ts` — so the CLI footer, the `desired-outcomes
get` `advisory` line and the landscape's `n<20` chip word the warning
identically: the count, the dimension that triggered it (the smaller of the two),
and the threshold. The advisory is a statement about the data, never a verdict on
the score, so the row still renders and still ranks; an estimate or an unknown
count produces no advisory rather than a fabricated `n=0`.

Each accepted score change is also recorded as a `ScoreSnapshot` in the same
append-only event log, so a score's history replays with the store. The sidecar
exposes it at `GET /api/outcomes/{outcome_id}/history`; `ScoreSnapshot` is
exported from `types.ts` and read through `fetchOutcomeHistory`. A snapshot
carries the score and its sample/method companions plus an optional `note`
(max 500 chars) recording why the number was given. A rejected mutation writes
no snapshot, so the history never shows a change that did not happen. The
selected outcome's detail card reads this history and shows the most recent
reason as a `note` line; the list cards do not, so a board does not issue one
request per outcome.

The signed change across that history is exposed separately at
`GET /api/outcomes/{outcome_id}/delta` (`since` optional), so the history list
keeps one shape across the local and MCP backends. The response carries the
per-dimension and opportunity differences plus a `direction` (`up`/`down`/
`flat`) taken from the opportunity sign — a consumer never infers an
"improvement" from a bare number. A missing dimension stays `null`, not `0`.

The alternatives inventory records what a customer uses today for each Job — a
product, a service, a workaround, a manual process, or `nothing` — and rates each
against an outcome with the customer's own `adequacy` (1–10). The sidecar exposes
`GET /api/alternatives` (optionally `?job_id=`), `GET /api/alternatives/{id}`,
`POST /api/alternatives`, `DELETE /api/alternatives/{id}`, plus the per-outcome
link reads and writes at `GET /api/outcomes/{id}/alternatives`,
`POST /api/outcomes/{id}/alternatives`, `DELETE /api/outcomes/{id}/alternatives/{alternative_id}`
and `GET /api/outcomes/{id}/existing-solution`. `Alternative`, `AlternativeLink`,
`ExistingSolution` and `OutcomeAlternative` are exported from `types.ts` and read
through `fetchAlternatives` / `linkAlternative`. The `existing-solution` read
returns the explicit three-state result `yes | linked_nothing | no_link_at_all`,
so the outcome detail can distinguish "we asked and there is nothing" from "we
have not asked" without inferring a solution from a score.

The segment card is the answer to "who is this for?": the people, the job they
are doing, the step their outcomes cluster on, and the verdict those outcomes
support. A verdict is never shown apart from the confidence behind it, and
outcomes that joined no cluster are listed under the card rather than folded in.
The board (`SegmentBoard.tsx`) resolves each segment's `outcome_ids` against the
canvas and shows the members themselves — every member's statement and its stored
score — so a segment is inspectable rather than a name to trust. The mean is
taken over scored members only, with an explicit `M not scored` beside it and
`Not scored` when nothing is scored; a missing score is never a zero. An id that
resolves to no outcome is dropped and counted, never invented. One line always
says where the people came from: an inferred group is a **candidate segment**,
grouped by the job it serves, while a supplied group is *people named from your
evidence*. Each member is a button that focuses that outcome in the landscape.
The strategy card carries Stage 6: the one path the evidence supports, the moves
it proposes, and **every path it beat with the reason**. The catalog requires at
least two rejected paths, so a strategy that records none cannot be validated.

The finding card is the one sentence the agent will not bury: a headline claim,
an impact band, the measured number behind it, and the real `Step.name` it
happens on. It carries no score, so nothing on it is computed. The step line is
read back from `canvas.steps` and omitted when the name does not resolve, a
sample canvas badges the card, and every number is the agent's own formatted
value. Its **View breakdown** action is a `detail` action: it opens the lens that
holds the record, focused on that record, without sending a message.

The conversation keeps the order the agent produced: a `delta` appends to the
open prose part, a `ui` event opens a card, and the next `delta` opens a new
paragraph after it. The opportunity score is computed from importance and
satisfaction when the agent omits it, so the ODI formula has exactly one home
(`src/lib/odi.ts`). Unknown component types degrade to a quiet fallback; a tree
that fails validation is dropped whole, and the surrounding prose still reads.

### Adding a surface

1. Add an entry to `CATALOG` in `apps/studio/src/ui/catalog.ts` — props as a
   JSON Schema subset, plus the description the model will read.
2. Register the component in `apps/studio/src/ui/registry.ts`.
3. Implement it in `apps/studio/src/ui/cards.tsx` (domain shape) or
   `apps/studio/src/ui/primitives.tsx` (composition).
4. Add the card to `website/content/landing.json` and a macro in
   `website/templates/_cards.html`. CI reads `catalog.ts` and fails when a card
   is missing from the built site.
5. Run `npm --prefix apps/studio test`. The `registry parity` test fails if the
   catalog and the registry drift apart.

No server change is needed, and no new dependency.

## Hosted (experimental)

The built SPA is also served from Cloudflare Workers at
**[https://agentic-odi.alehar.workers.dev/](https://agentic-odi.alehar.workers.dev/)**.
The UI loads without a backend. With no sidecar, chat is answered by the browser
BFF and captures are saved to IndexedDB; live MCP data needs the local sidecar
and MCP server. Pull requests get preview URLs from the `Deploy Worker` GitHub
Actions workflow; when Cloudflare is unavailable, the `Studio fallback preview`
workflow posts a static Netlify preview instead. See [Deployment](deployment.md)
for both setups.

## 1. Web — production build (recommended for a quick look)

```bash
npm --prefix apps/studio run build   # build the SPA into apps/studio/dist
python scripts/dev.py            # starts MCP :8000 + sidecar :8100
```

| Service | URL |
|---|---|
| MCP Server | http://localhost:8000/mcp |
| Living Studio | http://127.0.0.1:8100 |

`python scripts/dev.py` starts both processes concurrently; press **Ctrl+C** to
stop both.

## 2. Web — dev with hot reload

Vite proxies `/api` to the sidecar:

```bash
npm --prefix apps/studio run dev:full   # MCP + sidecar + Vite together
# open http://localhost:5173
```

## 3. Desktop — Tauri 2

The app spawns the MCP server and sidecar itself:

```bash
npm --prefix apps/studio run tauri dev     # dev window
npm --prefix apps/studio run tauri build   # bundles: .deb / .AppImage (Linux), .app / .dmg (macOS), NSIS .exe (Windows)
```

The window opens at 1100 × 700 — a focused first frame rather than a
full-desktop canvas — with a usable floor of 900 × 600 and `resizable: true`, so
the person grows it rather than shrinking it. Size, position, and the maximized
flag are restored on the next launch by `tauri-plugin-window-state`, so the
small default only applies to the first run. Only those three are restored:
decorations, fullscreen, and visibility stay the shell's business — the shell
keeps `main` hidden until the splash hands over.

### The launch splash (#963)

The desktop app opens on a branded splash — Odi the otter, the *Living Studio*
wordmark, and a short status line — then hands over to the main window. It
follows Tauri's splash pattern: `tauri.conf.json` declares two windows, `main`
with `visible: false` and a `splashscreen` window that setup shows only when the
splash is enabled, loading `splashscreen.html`. The frontend signals
`set_complete` one frame after React's first commit (with a short timer fallback
when a hidden window suspends animation frames); it does not wait for first-boot
work, so `main` can appear while background initialization continues. The Rust
shell reveals `main`, focuses it, and closes the splash.

Three details keep the splash from becoming a boot tax:

- **A short minimum display.** The splash stays up for at least 900 ms from
  visibility so a fast boot cannot blink it past, but a boot under 250 ms skips
  the wait entirely.
- **A bounded call and a watchdog.** The frontend stops waiting for the shell
  after 2 s, so a lost acknowledgement cannot hang startup; the shell's 8 s
  watchdog still reveals `main` if the report never arrives, so a bundle that
  failed to load or a renderer that crashed still gets a window.
- **An opt-out.** `AGENTIC_ODI_SPLASH=off` (or `0`) launches straight into `main`
  with no splash window at all.

The splash is a desktop window only. The browser build never renders it and keeps
its existing boot shell in `index.html`; the handover helper
(`src/lib/splash.ts`) is a no-op where Tauri is absent.

> [!NOTE]
> **Tauri prerequisites.** The desktop build needs the WebKitGTK toolchain and
> Rust 1.90+. On Debian/Ubuntu:
>
> ```bash
> sudo apt-get install -y libwebkit2gtk-4.1-dev build-essential pkg-config curl wget file \
>   libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf xdg-utils libfuse2t64
> ```
>
> The Tauri CLI (`@tauri-apps/cli`) is optional tooling installed via
> `npm --prefix apps/studio run tooling:install` (`apps/studio/package.tooling.json`,
> then `npm --prefix apps/studio run tauri`). The shell looks for sidecars in one
> order: the frozen binaries bundled under `resources/sidecars/<target-triple>/`,
> then `AGENTIC_ODI_REPO_ROOT`, then a repo walk from the cwd, then standalone.
> Bundled mode sets `AGENTIC_ODI_DB` and `AGENTIC_ODI_STUDIO_DB` under the OS
> app-data directory, and a missing or half-bundled set logs and falls back
> rather than faking health.

## Desktop signing & updater secrets

Code signing is **env-driven**: optional signing secrets can be absent, which
produces an unsigned artifact instead of failing. The updater signing key is
required: the release fails loudly without it. CI reads these from GitHub
Actions secrets.

macOS bundles are **ad-hoc sealed by default**: `bundle.macOS.signingIdentity`
is `"-"` in `tauri.conf.json`, so the finished `.app` carries a consistent
signature (`codesign --verify` passes) instead of the linker's signature
alone, which Gatekeeper reports as "damaged". Ad-hoc is not notarization —
this project holds no Apple Developer ID certificate, so a downloaded app
still needs the first-launch **Open Anyway** step documented in
[Installation](installation.md) (desktop app section). When
`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, and `APPLE_SIGNING_IDENTITY`
are configured in CI secrets, the workflow imports the certificate into a
temporary keychain before `scripts/build_sidecars.sh` signs the frozen sidecars
(and exports the signing variables for the Tauri bundle step, where
`APPLE_SIGNING_IDENTITY` overwrites the `"-"` config default), upgrading CI
builds to real Developer ID signing with no config edit; adding the notarization
credentials (`APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID`) enables
notarization as well.

| Secret | Purpose |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | Signs updater artifacts (`.sig`) and the `latest.json` manifest. A release fails loudly without it. Generate with `npm --prefix apps/studio run tauri signer generate`. |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Password for the private key (optional when the key has none). |
| `APPLE_CERTIFICATE` / `APPLE_CERTIFICATE_PASSWORD` | macOS Developer ID certificate (base64 `.p12`) and its password; imported into a temporary keychain before sidecar signing and again during the Tauri bundle step. |
| `APPLE_SIGNING_IDENTITY` | macOS signing identity (e.g. `Developer ID Application: Name (TEAMID)`). Set it together with `APPLE_CERTIFICATE`: the env value overwrites the ad-hoc `"-"` config default, and a certificate whose identity does not contain the configured value fails the build loudly rather than falling back. |
| `APPLE_ID` / `APPLE_PASSWORD` / `APPLE_TEAM_ID` | macOS notarization credentials. |
| `WINDOWS_CERTIFICATE` / `WINDOWS_CERTIFICATE_PASSWORD` | Windows Authenticode PFX (base64) and its password; imported by CI and injected into the bundle config. |

Releases are published by `.github/workflows/tauri-release.yml`. It starts when
a GitHub release is **published**, and on a `v*` tag push for hand-cut tags.
The published release is what matters: release-please creates releases through
the API, which never emits a tag-push event, so a tag-only trigger would leave
every release without binaries. Once the build has attached the bundles, a
`manifest` job runs `scripts/release_manifest.py write`: it discovers each
platform's bundle among the attached assets, copies that bundle's `.sig` into
the manifest's `signature` verbatim, signs `latest.json` with the project key,
and attaches both. A `verify` job then fails the release unless `latest.json`
advertises the release version (cross-checked against
`.release-please-manifest.json`), carries a signed artifact for Linux, Windows,
and both macOS architectures, and every advertised URL resolves.

`release-please` bumps the desktop app version from `extra-files`
(`apps/studio/package.json`, `apps/studio/src-tauri/tauri.conf.json`, and
`apps/studio/src-tauri/Cargo.toml`), so the installed version moves with every
release. Without that sync the updater can never see a newer manifest.

The app checks four seconds after launch, every six hours, and when the window
returns to the foreground after that interval. A found update downloads in the
background; the shell shows one quiet bar above the conversation with progress
and a single action. macOS and Linux stage the update as soon as its signature
verifies, so it also applies on the next ordinary launch. **Restart now** in the
bar, **Settings → Updates**, or the version line in the sidebar applies it
immediately. Windows needs the app to exit before its installer runs, so it
offers **Update & restart** instead. Dismissing the bar is safe: a staged update
still applies on the next launch, and check failures are reported in
**Settings → Updates** rather than interrupting the conversation. A failed check
never borrows the last attempt's timestamp: Settings says plainly that the app
could not check and names when it last reached the server successfully, or that
it has not yet. Below that, **Recent update activity** lists the most recent
updater actions of this session — checks, downloads, installs, skips and
dismissals — newest first and capped, so a support conversation starts from what
actually happened.

In-app updates are inactive in the browser build and in `tauri dev`; both say so
in **Settings → Updates**. The running version, commit, and build date live in
**Settings → About**, not in the Updates row.

`scripts/verify-desktop-update.sh` proves the path locally: it builds signed
0.1.0 and 0.2.0 AppImages against a throwaway key and a local `latest.json`,
runs 0.1.0 until it replaces its own file with 0.2.0, then runs the result and
asserts it checks without downloading anything.

The updater key pair itself — generating it, storing it, rotating it — is
covered under **Desktop updater signing keys** in [Deployment](deployment.md).

## Connecting an LLM

The Studio needs an OpenAI-compatible LLM backend with tool-calling support to
drive the agent. For a fully local setup, see
[Local LLM Backend](local-llm.md).

## Reviewing the conversation by hand

Timing, focus rings, drop targets, and menu placement are not things a test can
judge. Start the stack against a local model and a database of its own — a second
checkout sharing `~/.agentic-odi` can otherwise leave this one with a schema it
cannot open:

```bash
AGENTIC_ODI_STUDIO_DB=~/.agentic-odi/studio-review.db \
AGENTIC_ODI_BASE_URL=http://127.0.0.1:11434/v1 \
AGENTIC_ODI_MODEL=qwen2.5-coder:14b \
npm --prefix apps/studio run dev:full          # http://localhost:5173
```

Each row below names a state to reach and what is worth your own eyes.

| State | How to reach it | What to judge |
|---|---|---|
| Activity line | A turn whose first token is slow: a cold model, or a long prompt | The label moves *Waking the model* → *Opening your studio tools* → *Thinking*, the dots animate, an elapsed count appears after 3 s, and the reply does not jump the layout when it arrives |
| Streaming prose | Any turn | The caret trails the last word, the send button is a stop button, and scrolling away offers **Jump to latest** with a count of what arrived, without fighting the follow |
| Reasoning | A backend that streams `reasoning_content` or `reasoning` | The disclosure opens while it is written, settles to *Thought for Ns*, reopens on click, and never repeats the answer |
| Work row | A model that emits real `tool_calls`, then a page reload | The row reads *Working… · N calls* while the turn runs and *Worked for Ns · N calls* at rest; opening it lists the calls in the order they arrived without shifting the answer; the same turn reopened from the store counts its calls and invents no duration |
| Tool trace and sources | A model that emits real `tool_calls` | The dot pulses while the tool runs, the chip previews what came back, and the source names the tool the turn actually read |
| Approval | The same, asking it to write ("add a step to …") | The turn pauses on a card that states the consequence and lists the arguments; **Don't allow** offers an optional reason that reaches the model; the ask is never folded into the work row, a decline reads as a tool result and not an error, and a double click runs the tool once |
| Model picker | **Model** in the hint row; open it twice; narrow the window first | The list matches the backend, the configured id stays selectable, arrows/Home/End/Enter/Escape work, an offline backend explains itself and its Settings button is reachable from the keyboard, and it probes once per backend |
| Attachments | Paperclip, drag a file onto the composer, paste a screenshot, then drop a `.exe`; a read failure shows on the chip when the browser hands over a file it will not open (a locked transcript, or one the tab lost the handle to) | Thumbnail, name, size, state word, remove, and a **Retry** control on a failed row; the refused file never becomes a chip; the unreadable one stays as a chip marked *Could not read this file* with send disabled until it is retried or removed, and the draft and any other attachment survive it; the sent turn shows the same; the paperclip has a visible focus ring |
| Branches | Edit your own turn, then regenerate a reply | **Alternative N of M** with `‹`/`›`, and a reload reopens the branch you were reading |
| Reduced motion, narrow window | Turn on OS reduce-motion; then drag the window narrow | Shimmer, dots, cycling, and the landscape's underserved pulse stop; the ring stays drawn and the nodes do not move; the lens becomes a sheet, the composer stays usable, and menus stay on screen |
| Reduced transparency, more contrast | Turn on OS reduce-transparency, then more contrast | Every blurred panel becomes an opaque surface instead of glass; muted and faint text step up, hairlines thicken, and nothing overlaps or clips |
| Theme change | Toggle Appearance in Settings while watching the bar | The window cross-fades in about 120 ms with no white flash; with reduce-motion on it swaps instantly; selected text and the caret carry the accent |

Two things surprise people on a local model:

- **Warm it first.** Loading a 14B model can take minutes, while the sidecar gives
  a completion 15 s; the first turn after the model has been idle that long fails
  as *The model could not be reached*. The error is retryable and the retry works
  once the load finishes. Preload it right before a review with
  `curl -X POST localhost:11434/api/generate -d '{"model":"qwen2.5-coder:14b"}'`,
  or start Ollama with `OLLAMA_KEEP_ALIVE=2h` so an idle pause does not unload it
  (Ollama's own default is five minutes, and every later request re-applies it).
- **A model that prints JSON is not calling a tool.** Some coder models write
  `{"name": "get_jobs", …}` as prose; nothing is traced, so no chip and no
  source appears. Judge those rows on a model that returns `tool_calls`.

Settings come from the browser before they come from the sidecar: if the composer
still points at an old backend, set **Base URL** and **Model** in Settings once —
the picker writes the same place.

## Agent-Driven Testing

Type `/dev` in the AI assistant to trigger the full automated workflow: it starts
both processes, opens the browser, sends a test message, and reports the results.

Type `/test` to have the agent run all tests and report the results
automatically.
