---
title: Development
blurb: Lint, types, frontend checks, and the coverage map.
nav_group: Operate
nav_order: 1
slug: development
---

# Development

Everything below mirrors what CI runs. Install the workspace first:

```bash
uv sync --all-packages
```

## Linting, Formatting & Type Checks

Shared tooling lives in the root `pyproject.toml`, so one command covers every
Python project:

```bash
uv run ruff check .
uv run ruff format --check .
uv run mypy apps packages
uv run --directory website mypy .

# Security scanning
uv run bandit -c pyproject.toml -r apps packages website/
```

Bandit reads code patterns. It cannot say that a pinned version has a known
advisory, so a separate `dependencies` CI job asks the advisory databases
directly, for the Python runtime export, the Studio's npm packages, and the
Tauri `Cargo.lock`. Run the same three commands locally:

```bash
uv export --all-packages --format requirements-txt --no-hashes --no-dev > /tmp/req.txt
uvx pip-audit==2.7.3 -r /tmp/req.txt --skip-editable
npm --prefix apps/studio audit --omit=dev --audit-level=high
cargo audit --file apps/studio/src-tauri/Cargo.lock
```

The local `cargo audit` clones the live RustSec database. CI does not: the
`dependencies` job checks the database out at the last commit before the current
UTC midnight and audits with `--no-fetch`, so every run on the same day audits
the same data and the audited commit appears in the log (#1325). To reproduce a
CI result exactly, use the commit the failing run logged:

```bash
git clone --quiet https://github.com/RustSec/advisory-db.git /tmp/advisory-db
git -C /tmp/advisory-db checkout --quiet <commit-from-the-ci-log>
cargo audit --file apps/studio/src-tauri/Cargo.lock --db /tmp/advisory-db --no-fetch
```

An advisory the repository accepts rather than fixes is recorded in
`security/audit-ignore.toml` with a reason and an `expires` date no more than 90
days out; `scripts/audit_ignore.py` reads that ledger, builds the tools' ignore
arguments, filters `npm audit` (which has no ignore flag), and fails the job when
an entry is expired. Validate the ledger and preview the arguments with:

```bash
uv run python scripts/audit_ignore.py --check
uv run python scripts/audit_ignore.py --pip-args
uv run python scripts/audit_ignore.py --cargo-args
```

The audit is not part of `scripts/verify.py --changed`: it needs the lockfiles
rather than the diff, and its result does not depend on which files a pull
request touched. See
[ADR 0008](architecture/adr/0008-dependency-advisories-are-a-gate.md).

## Documentation Checks

`scripts/doc_check.py` keeps the living docs honest against the code:

```bash
uv run python scripts/doc_check.py
```

`docs/roadmap.md` is a pointer page, not a register. It keeps no shipped,
in-flight, or queued lists of its own — those facts live in `CHANGELOG.md` and
Releases, the open-pull-request list, and the `ready-for-dev` issue filter — so
no capability change has to edit a roadmap file to land.

It checks that documented CLI commands exist in the Typer tree, documented paths
exist on disk, documented `/api` routes are served by the Studio router,
documented `AGENTIC_ODI_*` variables are read somewhere, the README's Code
Overview paths exist, and the assistant-ui ledger on its own page is internally honest:
every Adopted row names a file that exists and cites a delivered issue or PR,
the group counts match the tally, and the projection in
[Living Studio](living-studio.md) matches the Adopted and Partial rows in it.

## The assistant-ui ledger

The coverage table has its own page, [The assistant-ui ledger](assistant-ui-ledger.md) — **52** of the library's 129 relevant capabilities deliver something a person can use, **20** more are carried by open issues, **26** wait on a named decision, and **31** are rejected with a reason. It moved off this page so the Development page stays inside its 100 KiB budget; `scripts/doc_check.py` still reads it there, and still fails if the projection in [Living Studio](living-studio.md) drifts from it.

## Frontend & Desktop Checks (studio)

The SPA and Tauri shell mirror their CI jobs locally:

```bash
npm --prefix apps/studio run lint        # ESLint
npm --prefix apps/studio run typecheck   # tsc --noEmit
npm --prefix apps/studio test -- --run   # Vitest on jsdom (run once)
npm --prefix apps/studio run test:visual # Vitest Browser Mode → Chromatic archives
npm --prefix apps/studio run build       # production build → apps/studio/dist
cd apps/studio/src-tauri && cargo fmt --check && cargo clippy -- -D warnings && cargo check
```

The build version is a single source of truth. `__STUDIO_VERSION__` is baked into
the Vite build from `apps/studio/package.json` (`vite.config.ts`) and exposed
through `src/lib/version.ts`; `src/lib/version.test.ts` fails if it drifts from
`package.json` or `.release-please-manifest.json`. `Settings → About` renders it,
and the diagnostics bundle records it together with its source (`build` or
`desktop`).

### Visual tests

`npm test` runs the jsdom suite and deliberately ignores `*.visual.test.tsx`.
Those files render one component state in Chromium under
`vitest.visual.config.ts`, and the `Chromatic` workflow publishes them on every
branch push so a reviewer can compare pixels component by component. Each test costs one billed snapshot per
build on the free 5,000/month allowance, which is why the two suites are split by
filename instead of running every test in a browser. Browser mode needs Chromium
locally: `npx playwright install chromium`. See
[Deployment](deployment.md) for the project setup and budget rules.

### The cold-start bundle budget

The first screen must not wait on everything the app can do, so the Vite build
splits the assistant runtime, the markdown renderer, and the Tauri API out of the
entry chunk with `build.rolldownOptions.output.codeSplitting` groups
(`vite.config.ts`), and emits `dist/.vite/manifest.json` so the budget script can
find the entry by role rather than by a hashed name.

`scripts/check_bundle_budget.mjs` measures the entry chunk and every chunk a cold
load pulls statically, and fails when the entry grows past the recorded baseline
in `scripts/bundle-budget.json` plus a 20% tolerance. CI runs it right after
`npm run build` in the `studio` job. After a deliberate change, re-record the
baseline and say why in the pull request:

```bash
npm --prefix apps/studio run build
node scripts/check_bundle_budget.mjs           # check
node scripts/check_bundle_budget.mjs --update  # re-record the baseline
```

### Copied components (`src/vendor`)

Tailwind v4 styles `src/vendor/**` and nothing else (issue #385). The stylesheet
imports the theme and utility layers with `source(none)` and then rescans that
directory alone, so no product class is ever generated and Tailwind's
document-wide reset stays out of the bundle. The product keeps rendering from
`src/styles/theme.css`, which `src/main.tsx` imports first; vendor utilities land
in `@layer utilities`, and an unlayered product rule always outranks a layered
utility, so the two can never fight over the same element.

`components.json` points the shadcn CLI at that stylesheet and at the `@/` alias,
which resolves to `src/vendor/` in the Vite config and in both tsconfigs. A copied
file therefore keeps the import paths it shipped with:

```bash
npx --yes shadcn@latest add button   # → apps/studio/src/vendor/components/ui/button.tsx
```

Every copied file carries a header naming the registry and any edit made after the
copy; refresh with the CLI instead of editing the markup by hand. Today that is one
line: the registry items import their class merger from the `cn` package, and the
vendor tree standardises on `src/vendor/lib/utils.ts`, so `npm rm cn` and point the
import back at `@/lib/utils` after each add.
`npm --prefix apps/studio test -- --run src/vendor` proves the scope by reading the
compiled stylesheet.

### Conversational UI coverage

The agent-composed surfaces, first-minute guidance, and the product tour are
covered at these levels. `ChatStage.test.tsx` covers the jump-to-latest control
while following a streamed turn — the arrival count, the polite announcement, the
return to the live end, and the keyboard path — and `arrivalCount.test.ts` holds
the pure count arithmetic:

| File | What it covers |
|---|---|
| `apps/studio/src/ui/protocol.test.ts` | Spec parsing: prop types, enums, ranges, required props, depth/node/size ceilings, unknown types |
| `apps/studio/src/vendor/vendor.test.tsx` | Tailwind scope: a vendor utility is compiled, a product-only utility is not, no preflight reset, the copied button renders |
| `apps/studio/src/ui/UiRenderer.test.tsx` | Card rendering, computed opportunity scores, action dispatch, per-node failure isolation, catalog/registry parity |
| `apps/studio/src/components/canvas/SegmentBoard.test.tsx` | The segment board's members and basis (#559): each segment lists its member outcomes with their stored scores, the mean is over scored members only with "Not scored" for none, an inferred group is called a candidate, a missing member is dropped and counted, a member opens in the landscape by mouse and keyboard, and the empty state names the next step |
| `apps/studio/src/components/canvas/OpportunityLandscape.test.tsx` | The landscape's honesty pass (#501): the plot draws a point only for a scored outcome, the underserved zone is sampled from `2 × importance − satisfaction > 10` (a boundary pair at one satisfaction lands on opposite sides), an unscored outcome appears under **Not scored (n)** with a **Score me** action that opens the score form without writing a rating |
| `apps/studio/src/assistant/convert.test.ts` | Every part mapping in both directions, unknown parts dropped, `content` preserved for history |
| `apps/studio/src/api/studioApi.test.ts` | Chat request serialization: visible-path messages and attachment fields match the sidecar schema |
| `apps/studio/src/diagnostics/` | Recursive secret/URL/path redaction, 256 KiB cap, opt-in memory-only capture, local-only metadata fetch, and accessible diagnostics preview/export |
| `apps/studio-api/tests/test_studio_diagnostics.py` | Metadata-only diagnostics response, safe database basename/counts, integrity state, and absence of row contents/config |
| `apps/studio-api/tests/test_boot_integrity.py` | A damaged store answers every data route with one `store_corrupt` body, health reports degraded, diagnostics and health stay reachable, the idle timer checkpoints and honors `AGENTIC_ODI_CHECKPOINT_SECONDS`, and a clean shutdown checkpoints and closes both stores |
| `apps/studio-api/tests/test_studio_chat_stream.py` | Streaming chat, opt-in approval decisions for contract writes and unknown tools, and read-only/local-tool classification |
| `apps/studio/src/components/chat/Conversation.test.tsx` | Prose and surfaces interleaved in the agent's order through the real runtime; card actions become messages; named alternative N of M and its switch; reasoning disclosure opens on request; the phase is announced and the reply is busy while streaming; failure retry |
| `apps/studio/src/assistant/quote.test.ts`, `src/components/chat/SelectionToolbar.test.tsx` | Quoting a passage verbatim with its attribution, one copy only, and no toolbar until text is selected |
| `apps/studio/src/components/chat/Composer.test.tsx` | Send, stop, the slash palette, keyboard focus, dropped and pasted attachments, refusal of unreadable files, and accessible attachment format/size limits in the runtime-bound composer |
| `apps/studio/src/assistant/pending.test.ts`, `src/components/chat/PendingCalls.test.tsx` | The pending-call strip (#390): only running and awaiting-approval calls appear, in transcript order, a settled call leaves the strip for the transcript, a clock is shown only when the store recorded a start, and the strip is never a second live region |
| `apps/studio/src/components/chat/StallNotice.test.tsx` | The eight-second silence line: appears only while a run is stalled, disappears when it settles, and announces once rather than on every tick |
| `apps/studio/src/assistant/dictation.test.ts`, `src/components/chat/Dictation.test.tsx` | The speech-recognition support gate, the microphone starting a session, and the absence of the control where the API is missing |
| `apps/studio/src/assistant/speech.test.ts`, `src/components/chat/Speech.test.tsx` | The speech support gate, speaking a settled reply, stopping on request and on Escape, and the absence of the control where the API is missing |
| `apps/studio/src/components/chat/ThreadComposer.test.tsx` | Recall of previously sent messages with `ArrowUp`/`ArrowDown`, draft restoration, and the editing and sending keys it must not break |
| `apps/studio/src/assistant/queue.test.ts`, `src/components/chat/QueueLane.test.tsx` | The follow-up lane (#410): enqueue preserves order, steer interrupts once, a cancel pauses instead of draining, a failed dispatch restores rather than drops; the lane rows read their text from parts and their Run-now and remove controls act on one item only |
| `apps/studio/src/components/chat/ModelPicker.test.tsx` | Listing and marking the configured model, selection writes through `saveSettings`, arrow/Enter/Escape operation, an unreachable backend explained with a Settings path, one probe per backend |
| `apps/studio/src/assistant/attachments.test.ts` | Acceptance by extension and type, the 5 MB image ceiling, and human-readable sizes |
| `apps/studio/src/assistant/starterCopy.test.ts` | The first-run starter lint: situation-first titles, material-first prompts, a promised artifact, no quality adjectives, no claim literal, and the untouched returning-user swaps |
| `apps/studio/src/components/chat/SuggestionPills.test.tsx` | A starter click sends its exported prompt verbatim, and a starter clicked while a reply streams enqueues instead of being dropped (#410) |
| `apps/studio-api/tests/test_studio_models.py` | Model listing sorted and deduplicated, offline without connecting, failed probe returned as a message, `/api/models` response shape |
| `apps/studio/src/state/StudioContext.test.tsx` | New, regenerate, and edit turns against a stubbed stream, the follow-up queue against a gated stream (#410), branch switching, approval answers |
| `apps/studio-api/tests/test_studio_ui_spec.py` | Catalog validation and `render_ui` tool-schema generation |
| `apps/studio-api/tests/test_studio_chat_ui.py` | `render_ui` interception, `ui` SSE events, and the correction fed back to the model |
| `apps/studio-api/tests/test_studio_chat_stream.py` | Reasoning and source events, attachment prompt assembly, terminal-event invariants |
| `apps/studio-api/tests/test_studio_chat_branches.py` | Turn ids and sibling branches: edit and regenerate produce a tree, not a rewrite |
| `apps/studio-api/tests/test_studio_conversations.py` | Branch tree endpoint, `head_id` patch, legacy linear fallback, conversation list ordering and turn counts, citation round-trip, idempotent retry, count-mismatch drop |
| `apps/studio-api/tests/test_studio_claims.py` | Claim parser: markers outside code, hypothesis tags, unknown ids downgraded, headings/questions/instructions exempt, list items, decimals, the three-record cap |
| `apps/studio/src/assistant/claims.test.ts` | Marker hiding while a reply streams (including a split marker and literal code), block splitting, claim-to-sentence mapping, seeded counts |
| `apps/studio/src/assistant/parts.test.tsx` | Claim chips open the record, hypothesis tag, uncited underline, missing record, sample chips, the no-citation banner, Escape |
| `apps/studio-api/tests/test_studio_approvals.py` | Gate lifecycle: resolve, timeout, double resolve, unknown id |
| `apps/studio/src/features/flags.test.ts` | Flag precedence (query → storage → env → default), value parsing, local overrides |
| `apps/studio/src/onboarding/machine.test.ts` | Tour transitions, no forward motion without a goal, versioned storage, malformed records |
| `apps/studio/src/onboarding/FirstRunWizard.test.tsx` | Never auto-opens, explicit open, full flow to a destination, skip/Escape, focus trap, resume, replay, inline model repair, flag off |
| `apps/studio/src/test/a11y.test.tsx` | axe-core WCAG 2.1 A/AA sweep over every shipping surface, the decision brief included, with zero violations; contrast is scoped to the token audit and documented there |
| `apps/studio/src/test/keyboard.test.tsx` | Shell landmarks and skip link, the tab path order (skip link → top bar → rail → transcript), and a project-wide AST scan for click handlers on non-controls |
| `apps/studio/src/styles/theme.test.ts` | Palette contrast in both themes (4.5:1 text, 3:1 focus ring) and no custom property referenced without a definition |
| `apps/studio/src/styles/tokens.test.ts` | The typographic and scalar foundation: `--font-display` and its fallback, five or more steps each of the type and spacing scales, the corner and leading scales, the light theme carries no `--font` override, the display face is self-hosted (no CDN) with `font-display: swap`, and `var(--font-display)` is applied at exactly four sites |
| `apps/studio/src/styles/bootShell.test.ts` | The inline shell in `index.html`: it sits inside `#root`, draws the bar/rail/stage, requests no font or image, stays under budget, keeps its literal colours in step with `theme.css`, and its inline script resolves a stored theme (or the media query) before React |
| `apps/studio/src/lib/theme.test.ts` | `resolveTheme`: the stored choice wins, the media query answers when nothing is stored, and dark is the last resort |
| `apps/studio/src/lib/boot.test.ts` | `removeBootShell` clears the shell on mount and is a no-op without one |
| `apps/studio/src/lib/desktopSplash.test.ts` | The desktop splash (#963): `tauri.conf.json` declares a hidden `main` and a shown `splashscreen`, the Rust shell exposes `set_complete`, reveals `main` once, holds a short minimum, and never strands the app (watchdog + frontend timeout + opt-out), and the splash page is branded, theme-aware, motion-light, and announced without trapping the keyboard |
| `apps/studio/src/lib/splash.test.ts` | `signalSplashComplete`: a no-op in the browser, one `set_complete` call on the desktop, never rejects when the shell is unreachable, and bounded by its ack timeout |
| `apps/studio/e2e/first-paint.spec.ts` | Playwright: the shell paints the token colour with JavaScript off and the bundle blocked, a stored theme wins over the system, and the handover to React keeps the colour |
| `apps/studio/src/lib/guidance.test.ts` | One hint at a time, context before evidence, silence before the first exchange, permanent dismissal, defensive storage |
| `apps/studio/src/components/BootFailurePage.test.tsx` | The boot failure page names the file and the last backup, offers recheck, and never offers to delete or overwrite the store |
| `apps/studio/src/App.test.tsx` | First-minute ordering: no tour or interview over the stage, tour on request, context hint after the first reply, job handoff, chosen surface opens, flag off in shell tests, and a complete introduction that saves the brief; a damaged store renders the boot failure page instead of the shell |
| `apps/studio/src/lib/intro.test.ts` | Introduction turns, parsing under empty, very long, and multi-fact replies, the proposed defaults, draft storage, and one-shot migration |
| `apps/studio/src/components/setup/IntroConversation.test.tsx` | Five turns, skip, Escape, in-place summary edits, and the accepted brief with role, team, and evidence |

## Website Checks (GitHub Pages)

The `website/` static site is part of the main CI workflow. Its tests assert the
committed OG art is reproducible and that the publish pipeline
(`website/tests/test_pages_deploy.py`) still exists:

```bash
uv run --directory website pytest tests/
```

The site is generated at CI time and never committed. CI runs `build_site.py` to
produce `_site` and uploads it as the `website-site` artifact for review.

Every page that uses the shared shell gets **its own social card**: `build_site.py`
calls `make_og.render_card()` with the page's own `og:title`, the docs nav group it
sits under, and the one number the page itself renders (the landing page's stat, the
MCP reference's tool count). Nothing is invented - a page with no number of its own
is drawn without one - and a page that ends up with no card fails the build with
`MissingCardError`. The cards land in the build output under `og/`, never in git.
`website/tests/test_og_pages.py` asserts the contract.

The landing page's primary call to action points at the **sample workspace**,
`website/sample/index.html`. Unlike the rest of the site it *is* committed, so
it survives an API outage and can be linked from the README. It is generated
from `website/content/sample-study.json` by `website/tools/build_sample.py`;
regenerate it after editing the fixture or `website/templates/sample.html`:

```bash
uv run python website/tools/build_sample.py          # write the committed page
uv run python website/tools/build_sample.py --check  # fail when it is stale
```

`website/tests/test_content_sync.py` runs the same comparison, so the page
cannot drift from the fixture, and it greps the committed file for an external
reference so the no-network rule is enforced rather than promised.

Publishing happens in `.github/workflows/pages.yml`: it runs those tests,
builds `_site` from `website/`, and deploys the artifact with
`actions/deploy-pages` on every push to `main`. There is no `gh-pages` branch,
so that workflow is the only thing that keeps
<https://alehar9320.github.io/agentic-odi/> online.

## Formatting workflow

- **When editing Python files**, either rely on the **pre-commit hooks** below
  (recommended) or run Ruff formatting directly before pushing:

  ```bash
  uv run ruff format .
  ```

- **CI behavior**:
  - CI runs `uv run ruff check .` to lint without modifying files.
  - CI runs `uv run ruff format --check .` to *verify* formatting only.
  - If CI fails on formatting, run `uv run ruff format .` locally, commit the
    changes, and push again.

## Pre-commit hooks

To run the checks automatically before each commit:

```bash
uv tool install pre-commit
pre-commit install
```

After this, `ruff` and `ruff-format` run on staged files whenever you commit.
You can also trigger them manually:

```bash
pre-commit run --all-files
```

## PR Risk Classification

Every pull request is automatically classified by the
[PR Risk Classification](../.github/workflows/pr-risk.yml) workflow, which runs
on `ubuntu-latest` at $0 cost with zero external dependencies. It scores the diff
(0–100) across three factors and applies a single, mutually exclusive label:

| Label | Meaning | Score |
|---|---|---|
| `safe to merge` | Low risk — small diff, docs-only, or tested source code | ≤ 20 |
| `needs a look` | Medium risk — standard feature work or missing test updates | 21–50 |
| `danger zone` | High risk — critical path (auth, migrations, billing, infra, workflows) or protected-file deletion | ≥ 51 |

Scoring factors:

- **File & line churn** — files changed and lines added/deleted (0–30 points).
- **Critical path override** — touching `auth/`, `migrations/`, `billing/`,
  `infra/`, `.github/workflows/`, or deleting a file in
  `.ci/protected-files.txt` forces the danger zone.
- **Test delta** — source code changed without a corresponding
  `*.test.*`/`*.spec.*`/`tests/**` file adds 20 points.

### PR labels

The same workflow also labels every pull request so a reviewer can read its
shape at a glance, without opening the diff. Labelling is deterministic — no
LLM calls, no network beyond the GitHub API — so it cannot invent a label.

| Axis | Labels | What it tells a reviewer |
|---|---|---|
| Provenance | `🤖 agent`, `👤 human` | Whether a coding agent or a human wrote it. Detected from the PR author, the branch prefix, and the commit identities, because agents in this repository push on the owner's account. |
| Size | `size/XS` … `size/XL` | How much there is to read: <50, 50–249, 250–799, 800–1999, 2000+ lines changed. |
| Domain | `area/studio`, `area/cli`, `area/core`, `area/infra`, `area/docs`, … | Which components the diff touches. A PR can carry several. |
| Supply chain | `dependencies` | A manifest or lockfile changed (`package-lock.json`, `pyproject.toml`, `Cargo.lock`, `go.sum`, …). Worth a careful read even when the diff is one line. |
| Agent telemetry | `breaking change`, `needs deep dive`, `telemetry invalid` | What the agent declared about its own work. |

#### Agent telemetry

Coding agents declare what they know in the pull request body. Add this block to
the description; the [pull request
template](../.github/pull_request_template.md) already includes it:

```html
<!-- AGENT_METADATA {"has_breaking_changes": true, "agent_confidence": "low"} -->
```

- `has_breaking_changes: true` applies `breaking change`.
- `agent_confidence: "low"` applies `needs deep dive`.
- A block that cannot be parsed applies `telemetry invalid`. The workflow keeps
  going either way and never fails the check suite on a malformed block.

Human authors can leave the block alone: the shipped defaults claim nothing.

Labels are managed idempotently. Each run adds the labels it computed and
removes the ones it previously added that no longer apply, so re-pushing a
branch corrects the size label instead of stacking a second one. The set of
labels this system owns is defined once, in `scripts/pr_labels.py`:

```bash
python3 scripts/pr_labels.py --managed          # list every managed label
echo '{"author":{"login":"x","type":"User"},"files":[]}' | python3 scripts/pr_labels.py
```

The risk tier labels (`safe to merge`, `needs a look`, `danger zone`) and the
merge-state labels (`ready-for-merge`, `merge-conflict`) are owned by other
workflows and are deliberately left alone. The workflow is silent: it updates
labels only and never posts PR comments.

### Merge-state labels

The [merge-conflict workflow](.github/workflows/label-merge-conflicts.yml) owns
the two labels a reviewer reads to know whether a pull request can land:

| Label | Meaning |
|---|---|
| `merge-conflict` | The branch cannot merge into `main` as it stands. |
| `ready-for-merge` | No conflict; the branch merges cleanly. |

GitHub computes mergeability lazily and answers `UNKNOWN` for a moment after
every push, so the workflow polls `mergeStateStatus` (up to ten times, six
seconds apart) before it decides. A state that is still `UNKNOWN` after the
retries leaves both labels untouched rather than guessing; a state that is
neither `clean` nor `dirty` (for example `behind`) clears `merge-conflict`
without claiming the PR is ready.

### Which files actually conflict

`scripts/doc_churn.py` ranks the files and top-level directories that appear in
the most merged pull requests, which is the churn that produces conflicts. It
is offline by default — it reads the saved fixtures payload — and shells out to
`gh` only with `--live`:

```bash
uv run python scripts/doc_churn.py --since 30d            # offline fixtures
uv run python scripts/doc_churn.py --since 30d --live     # the real history
uv run python scripts/doc_churn.py --since 30d --live --json
```

A path repeated inside one pull request counts once: the number is how many
pull requests touched a file, not how many file entries named it.

### Tiered Automated Triage (shift-left filtering)

The same risk workflow runs a third job, **triage**, which decides whether a
human may open the diff. It enforces the project's shift-left rule:

> **Humans should never read an unvetted AI PR.**

A pull request is vetted -- and becomes eligible for a human reviewer -- only
when it carries the `ready for human review` gate label. The triage job applies
it deterministically (no LLM, no PR code executed) from the provenance, risk
tier, and size labels the `labels` and `pr-risk` jobs just computed:

| Author | Risk tier | Gate decision | What a human sees |
|---|---|---|---|
| Human | any | `ready for human review` | The diff is open for review immediately. |
| Agent | `safe to merge` (≤ 20) | `ready for human review` | Automated vet complete; fast path to review. |
| Agent | `safe to merge` + `size/XL` | `needs human review` | Size alone warrants a first reviewer pass. |
| Agent | `needs a look` (21–50) | `needs human review` | Awaits an assigned reviewer before anyone reads the diff. |
| Agent | `danger zone` (≥ 51) | `deep dive` | Blocking deep-dive review; never auto-merged. |

The triage job owns the gate labels (`ready for human review`, `needs human
review`, `deep dive`) and manages them idempotently on every run, so re-pushing
a branch re-triages the pull request. It creates its own labels (the `labels`
job manages a different set), runs only on non-fork pull requests, and never
executes pull request code.

```bash
python3 scripts/pr_triage.py --labels labels.txt   # print the triage decision
```

## AI merge trust and authorization labels

Two labels work together to let an AI agent merge safe pull requests without
human review:

| Label | Meaning | Set by |
|-------|---------|--------|
| `ai-merge-safe` | The PR is non-disruptive and non-sensitive (AND-gated on risk, size, telemetry, sensitive areas, hygiene). | `pr-ai-merge.yml` |
| `ai-merge-authorized` | CI is green and the PR carries `ai-merge-safe` + `ready-for-merge`; an AI agent may auto-merge it. | `pr-ai-authorize.yml` |

### `ai-merge-safe` (labelling only — humans still merge)

The [PR AI merge trust workflow](.github/workflows/pr-ai-merge.yml) applies
`ai-merge-safe` only when every gate passes, and removes it when any gate
fails. Deterministic — no LLM calls, no network beyond the GitHub API, no pull
request code executed. Fork pull requests are skipped per-job.

| Gate | Requirement |
|------|-------------|
| Low disruption | `safe to merge` (risk score ≤ 20) |
| CI green, no conflicts | `ready-for-merge` |
| Small enough | `size/XS` or `size/S` (< 250 lines changed) |
| Clean telemetry | none of `breaking change`, `needs deep dive`, `telemetry invalid` |
| Non-sensitive areas | no CI/infra/release path, no deleted protected file, no dependency change |
| Hygiene | open, non-draft PR targeting `main` |

```bash
python3 scripts/pr_ai_merge.py --facts facts.json   # print the label or nothing
python3 scripts/pr_ai_merge.py --managed            # list owned labels
```

### `ai-merge-authorized` (CI green → AI agent may auto-merge)

The [PR AI merge authorize workflow](.github/workflows/pr-ai-authorize.yml)
applies `ai-merge-authorized` only when the PR carries `ai-merge-safe`, the
head commit's check suite is complete and green, `ready-for-merge` is present
(no merge conflicts), and hygiene passes (open, non-draft, targets `main`). It
is removed when any gate fails.

"Green" is `compute_ci_state()` in `scripts/pr_ai_authorize.py`: `CI green` and
`PR guardrails` must be successful, and every other GitHub Actions check run on
the head commit must be green except the advisory browser suite (`End-to-end`),
which `AGENTIC_ODI_E2E_BLOCKING=true` turns into a gate. The legacy combined
commit status is deliberately not consulted — it carries only third-party
statuses, so it reads `success` while CI is still queued. See
[ADR 0009](architecture/adr/0009-ai-merge-gate-reads-the-check-suite.md).

```bash
python3 scripts/pr_ai_authorize.py --facts facts.json   # print the label or nothing
python3 scripts/pr_ai_authorize.py --managed            # list owned labels
```

### Auto-merge (Phase 2)

The [PR AI merge act workflow](.github/workflows/pr-ai-merge-act.yml) arms
`gh pr merge --auto --squash` only on an open PR that carries
`ai-merge-authorized`, `ai-merge-safe` and `ready-for-merge`, whose head commit
passes the check-suite gate, and whose labels it has just re-read. The trigger
is narrowed to the labels that can change the decision, so an unrelated label
cannot arm a merge.

Arming is a request, not a decision: every run can disarm. If a gate stops
holding — the authorization or trust label is removed, a new push resets the
checks, a human adds `do-not-merge` or `needs human review`, or the suite goes
red — the workflow calls `gh pr merge --disable-auto` and says why in an
idempotent `## AI merge act` comment that names the head commit it judged.

### Branch protection (enforced on `main`)

A label is advisory; a status check is not. The `main-requires-ci-green`
ruleset on `main` requires these checks, and nothing can bypass them:

| Check / requirement | Purpose |
|---------------------|---------|
| `CI green` status check | Full CI matrix passes |
| `PR guardrails` status check | Diff-shape, body-truth, and fabrication gates pass |

The `protect-main` ruleset adds the branch-level rules: no deletion, no
non-fast-forward push, and every change arrives through a pull request.

A ruleset cannot require a *label* — its rule types are checks, reviews, and push
rules, not labels — so `ai-merge-safe` is enforced one step later, by the merge
path: gate 1 of `scripts/pr_ai_authorize.py` refuses `ai-merge-authorized`
without it, and `pr-ai-merge-act.yml` arms auto-merge only on that label. A pull
request can therefore satisfy both checks and still not be auto-merged; what stops
it is the missing label and the `do-not-merge` / `needs human review` labels, not
GitHub settings.

Rulesets are repository settings, not files, so this cannot be enforced from the
checkout. `tests/test_adr_index.py` checks the names the documents claim against
the job names in `.github/workflows/ci.yml` and
`.github/workflows/pr-guardrails.yml`, so a renamed job fails on the pull request
that renamed it. See [ADR 0007](architecture/adr/0007-branch-protection-enforces-checks-not-labels.md)
for the decision and the deferred `label gate` check.

## Testing

See `.agents/workflows/test.md` for the test tiers. **Before opening a PR**, run the pre-PR tier:

```bash
uv run python scripts/verify.py --changed   # required CI checks the diff can drive (PR bar)
uv run python scripts/verify.py --default   # adds repo-wide mypy, studio build, site build
uv run python scripts/verify.py --full      # local matrix; e2e/Tauri/audit stay CI-only
```

Per-command ceiling is 300s; designed for a 10–30 minute agent budget. CI owns
`--full`. The gate prints which tier covers each required CI job and why the
rest are CI-only; `tests/scripts/test_verify_ci_parity.py` keeps that table
equal to `ci-green.needs`. The PR body must list the tiers run and skipped.

Tests use **pytest** with **pytest-asyncio** (strict mode) and run entirely
in-memory — no running server required. Tests live next to the package they
cover.

The MCP server contract test compares the live FastMCP registry with
`packages/core/src/agentic_odi_core/contract.py`, so add or change a tool in
both places. The CLI local-backend contract test keeps `_LOCAL_HANDLERS` aligned
with the same tool names.

### Artifact structure

An artifact is HTML a person reads without the app: a built website page, the
sample workspace, the offline shell, the decision brief. All of them are judged
by one rule set, `scripts/artifact_a11y.py`, which reports six structural defects:

- `single-h1` — the document holds exactly one `<h1>`; none and two are both defects.
- `heading-order` — a heading never skips a level.
- `table-caption` — a data table is named, by a `<caption>` or by an
  `aria-labelledby` that resolves to an `id` the document actually contains.
- `table-header-scope` — every `<th>` declares `scope` of row, col, rowgroup or colgroup.
- `image-label` — an `<img>` carries `alt`, and an `<svg>` is either decoration
  (`aria-hidden="true"`) or a chart with a label a reader can be told.
- `duplicate-id` — no `id` is used twice, so a link or a label cannot point at the
  wrong element.

```bash
uv run pytest tests/scripts/test_artifact_a11y.py           # the rules, on fixtures
uv run pytest website/tests/test_site.py -k artifact_audit   # every built page against them
```

`scripts/artifact_renderers.py` is the inventory: one row per renderer, plus the
artifacts that have none. `tests/scripts/test_artifact_inventory.py` scans the
artifact roots for the markup that gives a renderer away, so a new file writing
`<h1>` or `<table>` under one of those roots fails the suite by name until it is
registered as a `Renderer(...)` row.

Zero violations is a structural check. It is not WCAG conformance and it is not
a screen-reader certification — nobody has read these artifacts with an actual
reader, which is ALH-252's work. The memo, the one-pager and the shared page are
recorded in the inventory as having no renderer at all, so there is nothing here
to audit for them yet.

### End-to-end testing

The browser-level suite lives in `apps/studio/e2e/` and runs with
[Playwright](https://playwright.dev). It drives the real Studio against the
real sidecar and MCP server, with no mocked network calls, so it covers the
seams the other tiers cannot: the SPA's assumptions about the sidecar's
response shapes, the sidecar's hydration of the canvas, and the first-run
wizard's ordering relative to the rest of the app.

```bash
npm --prefix apps/studio run build            # the sidecar serves apps/studio/dist
npm --prefix apps/studio run test:e2e         # the product suite
npm --prefix apps/studio run test:e2e:smoke   # the blocking @smoke subset
npm --prefix apps/studio run test:e2e:visual  # the opt-in screenshot contract
npm --prefix apps/studio run test:e2e:ui      # the Playwright UI
```

The first run needs the browser once:

```bash
npx --prefix apps/studio playwright install chromium
```

Playwright's `webServer` array starts the MCP server, the Studio sidecar, and
a second sidecar on the MCP passthrough backend. `chromium` (the local
backend, the product default) and `mcp-backend` (the passthrough) make up
`test:e2e`; a spec is collected by exactly one of them.

A third project, `screenshots`, is added only when `PR_SCREENSHOTS=1` is set.
It runs `e2e/pr-screenshots.spec.ts`, which writes one PNG per key screen into
the `pr-screenshots` directory under `apps/studio` for human review. The
default `test:e2e` run never sees it. The `pr-screenshots` workflow sets the
variable, captures the screens against a live backend, pushes them to a
per-PR `pr-screenshots/pr-<number>` branch (deleted when the PR closes), and
embeds them inline in a single comment on the pull request. The job is advisory — `continue-on-error:
true` and no membership in `ci-green`'s `needs` — so a screenshot failure
cannot block a merge.

Locators bind to what a user perceives — a role, a label, or visible text —
never to a `data-testid`, of which the application has none, and never to a CSS
class. When a test needs data behind it, it seeds through the API rather than
through the UI, so the test stays about the view it is actually checking.

Every spec imports `test` and `expect` from `e2e/fixtures.ts`. Its automatic
fixture resets the shared studio — jobs, conversation memory, unread signals —
before each test, so no spec inherits another's writes and the result does not
depend on the order Playwright chose. A spec that imports from
`@playwright/test` directly gets the shared state back.

CI runs two browser jobs. `e2e-smoke` is **required** and runs the `@smoke`
tagged subset with `--retries=0`. `e2e` runs the whole suite and stays advisory:
set the repository variable `AGENTIC_ODI_E2E` to `false` to skip it, or
`AGENTIC_ODI_E2E_BLOCKING` to `true` to make it block. Its summary lists every
failure with its locator and call site, plus every test that passed only on
retry.

`test:e2e:visual` is opt-in because the repository has committed no screenshot
baselines yet; running it in the product lane made that lane permanently red.

A flaky spec is fixed or parked, never left to retry: `e2e/quarantine.ts` +
`// quarantined: #<issue> <YYYY-MM-DD>` in the spec, with
`src/test/e2eQuarantine.test.ts` failing the entry after thirty days. See
[Testing](architecture/testing.md#a-flaky-spec-is-fixed-or-parked-never-retried-indefinitely).

## Cold-open budget

A study at scale must reach an interactive screen in under a second, or a PM
batches their work instead of checking something. The reference study is 1,500
outcomes over 30 jobs, each with a complete eight-step job map and one customer
quote per outcome (3,270 events). It is generated deterministically by
`agentic_odi_core.corpus.build_corpus`, so the number is comparable between runs
and machines:

```bash
uv run python scripts/gen_corpus.py --out /tmp/corpus.db
```

The number is measured per segment, because the fix differs per segment, and the
regression tests live with the segment they cover:

```bash
uv run pytest packages/core -k perf --no-header -q
npm --prefix apps/studio test -- --run src/components/canvas/opportunityLandscape.perf.test.tsx
```

**Reference environment:** AMD EPYC 9B14, 4 vCPU, 15 GiB RAM, Linux, Python
3.13.15, `uv` 0.13.5, median of seven cold-open runs.

| Segment | Before | After | Fix |
|---|---|---|---|
| Store open (`_load_snapshot` replay) | 32 ms | 27 ms | Unchanged; replay itself was never the bottleneck. |
| Canvas assembly (`fetch_local_canvas`) | 1,146 ms | 23 ms | `_sync` now reads only events appended since the last apply (`get_stream(after_id=…)`) instead of re-parsing the whole log on every read. One assembly read 206,010 rows; it now reads 3,270. |
| First interactive render (SPA matrix) | 590 ms | 162 ms | The landscape plots the 200 highest-opportunity outcomes above the fold and offers "Plot all"; 8,957 DOM nodes became 1,709. |

Cold open, end to end, is store open plus assembly plus first render: **32 + 1,146
+ 590 ≈ 1,768 ms before, 27 + 23 + 162 ≈ 212 ms after.**

The Python bounds in `packages/core/tests/test_perf_cold_open.py` are deliberately
loose (2 s per segment — roughly an order of magnitude over the reference number).
A tight wall-clock bound on a shared runner fails on a busy box and gets deleted
within a month. The deterministic guard is
`test_perf_canvas_assembly_does_not_rescan_the_whole_log`: it counts rows read
rather than seconds, and a return to the full rescan (206,010 rows) fails it on
any machine.

## Render budget

The cold-open number above is one screen appearing. The second cost is a screen
that re-renders while you use it, and that is what the Studio's state splits
(#503, #504, #505) are for. Their precondition is a number, so
`apps/studio/src/test/renderCounts.tsx` counts renders and
`src/state/StudioContext.test.tsx` pins them.

Four surfaces are instrumented — the composer, the opportunity landscape, the
workbench rail, and the banner area — mounted inside the real provider stack.
A counter rendered *beside* a context consumer cannot see that consumer re-render
(React bails out below a provider whose children element is stable), so each
surface is wrapped in a `Profiler` and the number is commits that included it.

| Scenario | composer | landscape | rail | banners |
|---|---|---|---|---|
| Forty streamed deltas | 5 | 2 | 2 | 2 |
| Twenty keystrokes in the composer | 40 | 0 | 0 | 0 |
| One health poll turning unhealthy | 1 | 1 | 1 | 5 |

Baseline recorded on 2026-11-05 at commit `c403ba17`.

```bash
npm --prefix apps/studio test -- --run src/state/StudioContext.test.tsx   # the budget
npm --prefix apps/studio test -- --run src/test/renderCounts.test.tsx     # the harness
```

Two things make these numbers usable. They are **exact, not ceilings**: the split
issues may only lower a row, and a rise — or a drop — fails with the surface
named, so it has to be argued with and re-recorded in the same pull request. And
the scenario starts only once the boot has gone quiet: the harness waits for the
fetches the boot left in flight, because a health answer landing mid-typing
otherwise measures the race instead of the interaction.

The harness is imported by tests alone, and the shipped bundle is byte-identical
to the baseline it was taken against (`index-BLu6eXb1.js`, 1,321.24 kB / 392.52 kB
gzip; `index-BXj2fr1g.css`, 106.89 kB / 20.56 kB gzip). A wall-clock render
budget is deliberately not asserted: it would fail on a busy runner for reasons
unrelated to the code under review.

## Test Coverage

CI runs the suite on Python **3.10, 3.11, and 3.12** and uploads one combined
`coverage.xml` from the 3.12 job to
[Codecov](https://codecov.io/gh/alehar9320/agentic-odi).

The Codecov upload authenticates with the `CODECOV_TOKEN` repository secret and
is non-blocking (`fail_ci_if_error: false`), so a Codecov outage or a fork PR
without secrets cannot fail the test job. The badge at the top of the README
tracks `main`, which is the baseline every PR is compared against:

- **Project** status requires at least **90%** coverage (`target: 90%`) and
  tolerates a 1% dip from `codecov.yml`.
- **Patch** status is informational for now, so new code can land while the
  suite catches up.

Codecov itself never fails the build (`fail_ci_if_error: false`), so the same
floor is enforced locally: `[tool.coverage.report] fail_under` in
`pyproject.toml` makes any run with `--cov` fail below **89%** — the 90% target
minus codecov's 1% tolerance. The current measurement is ~89.2%, so the gate has
little slack; raise `fail_under` as coverage improves rather than lowering it to
unblock a change.

To reproduce the report locally:

```bash
uv run pytest \
  --cov=agentic_odi_cli \
  --cov=agentic_odi_connectors \
  --cov=agentic_odi_core \
  --cov=agentic_odi_mcp_server \
  --cov=agentic_odi_studio_api \
  --cov-report=term-missing \
  --cov-report=xml:coverage.xml
```

> [!NOTE]
> Coverage is only collected for the Python packages. `apps/studio/` and test
> directories are excluded in `codecov.yml`.

### Conventions

- Test files live under each project's `tests/` directory and are named
  `test_*.py`.
- Root `tests/` is reserved for cross-package checks (`contract/` and
  `scripts/`).
- Every async test is decorated with `@pytest.mark.asyncio`.
- Use `Client(mcp)` directly (no HTTP server needed) for fast, isolated tests.
- The MCP server's `configured_server` autouse fixture names a fresh
  `InMemoryRepository` before each test.

### Test Coverage Map

| Area | What it covers |
|---|---|
| `packages/core/tests/` | Domain models, opportunity scoring, `ODIService`, repository implementations, SQLite persistence and its numbered schema-migration ledger, schema, the deterministic study corpus, the onboarding funnel counters, and the per-segment cold-open budget |
| `apps/mcp-server/tests/` | Full ODI workflow, entity parity, context tools, Customer Outcomes, evidence, tool errors, and HTTP transport startup |
| `apps/studio-api/tests/` | Health, config, canvas, SSE chat, SPA fallback, MCP hydration, probes, step/outcome passthrough, and the funnel endpoints |
| `apps/cli/tests/` | Backend selection, local/remote CRUD, chat, wizard, onboarding, updates, rendering, the funnel report, connectors, and startup performance |
| `packages/connectors/tests/` | Catalog presets, registry persistence, factory, MCP and REST connectors, evidence mapping, and sink |
| `tests/contract/` | Live MCP tool surface and CLI local-handler parity |
| `tests/scripts/` | `scripts/dev.py` startup, port checks, signals, and shutdown; PR guardrails; documentation drift; the artifact structural rules and the renderer inventory gate |
| `apps/studio/src/**/*.test.ts` | SPA units: ODI math, transport bridge, SSE parser, sidecar client |
| `apps/studio/src/**/*.visual.test.tsx` | Component states captured for Chromatic visual review |
| `apps/studio/e2e/` | Browser journeys against the real stack: the conversation, the first-run starters, capturing an outcome, the opportunity landscape, the workspace views, and the MCP passthrough backend |
| `website/tests/` | Static site integrity, the sample workspace fixture and its no-network contract, every built page through the artifact rule set, OG art reproducibility and the per-page social cards, and README sync |

> [!TIP]
> Type `/test` in the AI assistant to have the agent run all tests and report the
> results automatically.

## Store schema version

The SQLite event store records its file-format version in the database file
itself — `PRAGMA user_version` — and moves forward through the numbered ledger in
`packages/core/src/agentic_odi_core/migrations.py`:

- `MIGRATIONS` — an ordered tuple of `Migration` steps. The step whose
  `version` is `n` upgrades a store from `n - 1` to `n`. `odi.db` owns this
  ledger; `studio.db` passes its own (`studio.memory.STUDIO_MIGRATIONS`) to the
  same runner.
- `CURRENT_VERSION` — `len(MIGRATIONS)`, the format this build opens.
  `agentic_odi_core.intent_store.CURRENT_SCHEMA_VERSION` is the name the store
  and `docs/integration.md` use.
- `tests/scripts/test_migrations_registry.py` fails when the current version is
  raised without a registered step, or when a version is skipped.

`migrate()` runs on every open of `odi.db` and `studio.db`:

- A store already at the target version is left untouched (no migration, no
  version write).
- A pre-ledger store reads as version `0`, so every step in the ladder runs
  against it once.
- The ladder runs **in order inside one transaction**, and the `user_version`
  write happens in that same transaction: a step that raises rolls back its data
  *and* schema changes together, so a half-migrated event log can never be left
  behind.
- A store written by a newer build is refused on open with
  `SchemaVersionError` — a `StoreError`, so the HTTP mapping keeps it at 500 —
  naming the stored version, the version this build supports, and `odi update`.
  The refusal runs before the `journal_mode=WAL` pragma, so the file is left
  byte-for-byte unchanged.

A schema change is a **new numbered migration**, never an edit to a released one.
An additive field that needs no data change must not raise the version.

## Contract drift snapshot

`tests/contract/test_contract_snapshot.py` pins three surfaces together so an
accidental change fails CI instead of a customer: `contract.TOOL_SPECS`, the
live FastMCP registry's input schemas, and `schema.odi_schema()`.

When you make a **deliberate** change to any of those, regenerate the snapshot
locally, then review the diff like code before committing:

```bash
uv run pytest tests/contract/test_contract_snapshot.py --inline-snapshot=fix
```

CI never accepts a snapshot automatically; drift fails the build. A newly
accepted snapshot is not proof of backward compatibility — an intentional
breaking change needs its own compatibility decision.

## The ninety-second tour

`docs/tour/README.md` and `docs/tour/tour.cast` are generated, never hand-edited.
Regenerate them in one command after a change that affects the walkthrough:

```bash
uv run python scripts/tour.py
```

`scripts/tour.py` executes every command in `docs/tour/script.md` against a
disposable store, so a command that no longer runs fails the build rather than
rotting in prose. `tests/test_tour.py` fails if the committed artifacts differ
from a fresh run, if the walkthrough exceeds the ninety-second budget, or if a
documented command cannot be executed.

## Agent Session Tracking

Agent sessions are captured with the [Entire](https://docs.entire.io/overview)
CLI. The repository integration lives in `.entire/settings.json`,
`.cursor/hooks.json`, and `.opencode/plugins/entire.ts`. Run `entire status` to
confirm it is enabled and `entire checkpoint list` to inspect captured
checkpoints.
