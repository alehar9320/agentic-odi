---
title: Development
blurb: Lint, types, and frontend checks.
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
uv run mypy apps packages scripts
uv run --directory website mypy .

# Security scanning
uv run bandit -c pyproject.toml -r apps packages scripts website/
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
arguments, filters `npm audit` (which has no ignore flag), fails the job when
an entry is expired, and warns when an entry has fewer than 14 days left so the
renewal or fix lands before the whole branch is blocked. Validate the ledger and
preview the arguments with:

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
every Adopted entry names a file that exists and cites a delivered issue or PR,
and no Planned entry names a primitive already imported in `apps/studio/src/`.

## The assistant-ui ledger

Each capability in [The assistant-ui ledger](assistant-ui-ledger.md) is stored in its own JSON file under `docs/assistant-ui-ledger/` so concurrent pull requests never conflict on a shared table or count block. Run `uv run python scripts/assistant_ui_ledger.py --score` for the live tally, `--render` for the full tables, or `--check` (also run by `scripts/doc_check.py`) to validate every entry. The coverage tables, score, and the projection in [Living Studio](living-studio.md) are generated at site build time rather than committed in git.

## Frontend & Desktop Checks (studio)

The SPA and Tauri shell mirror their CI jobs locally:

```bash
npm --prefix apps/studio run tooling:install # optional Playwright/Chromatic/Tauri CLI (needed for full typecheck & visual/e2e)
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

### TypeScript stays on 5.x

The Studio pins `typescript` to `^5.9.3`, and `.github/dependabot.yml` ignores
semver-major `typescript` updates for `/apps/studio` so Dependabot stops
re-proposing them. A major cannot install: `openapi-typescript@7` declares
`typescript ^5.x` and `@typescript-eslint@8` declares `<6.1.0`, so `npm ci`
fails with `ERESOLVE` before any job runs.
`tests/scripts/test_dependabot_config.py` pins both halves of that decision — the
ignore rule, and the peer ranges the rule rests on. When the peers widen, that
test fails and names the rule to delete, so the pin is retired on purpose instead
of lingering as stale policy.

### Visual tests

`npm test` runs the jsdom suite and deliberately ignores `*.visual.test.tsx`.
Those files render one component state in Chromium under
`vitest.visual.config.ts`, and the `Chromatic` workflow publishes them whenever
a push changes `apps/studio` so a reviewer can compare pixels component by
component. TurboSnap (`onlyChanged` plus the plugin's `turboSnap`) captures only
the tests whose Vite module graph changed: an affected test costs one billed
snapshot, an unaffected test is copied at 0.2, and a build with no affected test
is bypassed at 0. Pushes outside `apps/studio` are skipped with `--skip` for 0
billed snapshots. Browser mode still needs Chromium locally:
`npx playwright install chromium`. See [Deployment](deployment.md) for the
project setup, quota fallback, and full budget rules.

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
document-wide reset stays out of the bundle. The product sheets live in a
`product` layer, and `src/styles/entry.css` is the only file that states the order
(issue #384): one `@layer theme, base, components, product, utilities;` line, then
the product sheets imported `layer(product)`, then the vendor sheet as generated.
An unlayered rule outranks every layered one, specificity included, so while
`theme.css` was imported unlayered a copied component lost its own utilities to
product element rules; with `product` declared below `utilities` the utility wins
where one is actually used, and no product selector needs `!important`.
`src/main.tsx` imports `entry.css` and no other stylesheet.

Two guards hold the line, because the interesting part is a rule no jsdom run can
see. `src/styles/entry.test.ts` reads the sources so the order stays declared in
one place, and `src/vendor/layering.visual.test.tsx` measures computed styles in
Chromium — jsdom resolves no cascade for `@layer`, so only a browser proves a
utility actually outranks a product rule.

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

One product sheet is still unlayered: `src/onboarding/onboarding.css` is imported
by the wizard chunk rather than by the entry, so it outranks utilities the way the
theme used to. Nothing outside `src/vendor` renders a copied component today, which
is why that is a note and not a bug — layer it the same way before placing one
inside the wizard.

### Conversational UI coverage

The agent-composed surfaces, first-minute guidance, and the product tour are
covered at these levels. `ChatStage.test.tsx` covers the jump-to-latest control
while following a streamed turn — the arrival count, the polite announcement, the
return to the live end, and the keyboard path — and `arrivalCount.test.ts` holds
the pure count arithmetic. The two-turn score flow is covered by
`test_studio_score_plans.py` and `test_studio_score_gate.py` on the sidecar, the
answer/skip route in `test_studio_conversations.py`, and the card and stream
resolution in `ScoreBasisCard.test.tsx` and `StudioContext.test.tsx`. Every test
file, with the one line it says about itself, is in
[the test map](reference/test-map.md); it is generated from the files, so adding
a test means writing a docstring, not editing a list here.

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

## Pinned GitHub Actions

Every external Action in `.github/workflows/` and `.github/actions/` is pinned
to a full commit SHA with its version in a trailing comment
(`actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7`), because a
moved upstream tag would otherwise change the code that runs with this
repository's token. Local Actions stay referenced by path.

A ref-driven action reads its version from that `@ref`: a
`dtolnay/rust-toolchain` pin therefore also passes `toolchain: stable` and
names a commit on the action's default branch, because commits outside that
branch can be garbage-collected upstream. `dependabot.yml` keeps the
`github-actions` entry for `/` plus one per composite action directory, and
`tests/scripts/test_workflow_action_pins.py` rejects a mutable reference, a
missing tag comment, a ref-driven pin without its input, or an uncovered
directory.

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

### CI Label

The [CI Label](../.github/workflows/ci-label.yml) workflow owns one label, and
only one:

| Label | Meaning |
|---|---|
| `ci-pending` | A check is still running and nothing else blocks the pull request, so CI is the only thing between it and a human review. |

It is the complement of the merge-state pair below, not a second writer of it.
`ready-for-merge` has exactly one owner — the
[merge-conflict workflow](.github/workflows/label-merge-conflicts.yml), which
derives it from `mergeStateStatus` when `CI` completes — because the AI-merge
path reads that label (ADR 0009). Two workflows computing it from different
facts would flap a gate a merge depends on.

The label therefore moves one way:

1. A pull request gets no label while it has no checks yet, is a draft, has
   merge conflicts, has a failing, cancelled, or timed-out check, or has a
   `CHANGES_REQUESTED` review.
2. Once a check is unfinished and none of those block it, `ci-pending` is
   applied.
3. When no check is unfinished any more, `ci-pending` is removed. It is never
   replaced by `ready-for-merge` here; the merge-conflict workflow owns that.

It is driven by the events that change those facts: the pull-request events
(`opened`, `synchronize`, `reopened`, `ready_for_review`,
`converted_to_draft`), and `CI` and `PR guardrails` starting and finishing
through `workflow_run`. `check_run` and `check_suite` cannot be that trigger:
GitHub does not fire them for suites Actions created itself, so the label would
be applied on a push and never removed. A six-hourly sweep re-derives the label
on every open pull request, so a workflow outside that list finishing last
cannot leave it behind. A fork pull request is skipped on its read-only
`pull_request` event and labeled by its `workflow_run`, which carries the base
repository's token.

The workflow checks out `main`, not the pull request's head, and runs only this
repository's `scripts/ci_label.py`: a job holding a write token never executes
the code it is labelling. Event values reach the shell through `env:`, never
through `${{ }}` interpolation inside a `run:` block, so a branch name cannot
become a command. The logic is deterministic and pure:

```bash
python3 scripts/ci_label.py --managed          # list every managed label
echo '{"is_draft":false,"mergeable":"MERGEABLE","base_ref_name":"main","reviews":[],"check_runs":[{"name":"lint","status":"IN_PROGRESS","conclusion":null}]}' | python3 scripts/ci_label.py
```

Both `CheckRun` entries (`status`/`conclusion`) and legacy `StatusContext`
entries (`state`) are understood, so an old commit status cannot pin the label
forever. Labels are managed idempotently: each run removes every managed label,
then adds the ones the current state implies.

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

`pr_ai_authorize.py` computes readiness. The
[merge autopilot](../.github/workflows/pr-merge-autopilot.yml) owns the labels
and arms behind `AGENTIC_ODI_MERGE_AUTOPILOT_WRITE=true`
([ADR 0014](architecture/adr/0014-merge-readiness-is-computed.md)).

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

### PR Ship (auto-merge train)

See [PR Ship](pr-ship.md) for the deterministic diff-first high-risk policy, serial merge-train workflow (`../.github/workflows/pr-ship.yml`), and CLI (`scripts/pr_ship.py`).

### Branch protection (enforced on `main`)

A label is advisory; a status check is not. The `main-requires-ci-green`
ruleset on `main` requires these checks with `strict_required_status_checks_policy: true`
and the merge queue enabled, and nothing can bypass them:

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

The guardrail threshold is `max_behind: 10` in `.github/pr-guardrails/config.yml`.
Rulesets are repository settings, not files, so this cannot be enforced from the
checkout. `tests/test_adr_index.py` checks the names the documents claim against
the job names in `.github/workflows/ci.yml` and
`.github/workflows/pr-guardrails.yml`, so a renamed job fails on the pull request
that renamed it. See [ADR 0012](architecture/adr/0012-require-current-branches-and-queue-merges.md)
for the decision and the deferred `label gate` check.

## Testing

See `.agents/workflows/test.md` for the test tiers. **Before opening a PR**, run the pre-PR tier:

```bash
uv run python scripts/verify.py --changed   # required CI checks the diff can drive (PR bar)
uv run python scripts/verify.py --default   # merge-review bar: adds repo-wide mypy, studio build, site build
uv run python scripts/verify.py --full      # local matrix; e2e/Tauri/audit stay CI-only
```

Per-command ceiling is 300s; designed for a 10–30 minute agent budget. A
command that reaches that ceiling stops its whole process tree and fails the
tier with exit code 124. A base or head ref that cannot resolve, or a
`git diff` that exits non-zero, fails the tier before running checks, names
the ref, and tells you to run `git fetch origin main` or pass `--base`; there
is no fallback to another file set. CI owns `--full`. The gate prints which
tier covers each required CI job and why the rest are CI-only;
`tests/scripts/test_verify_ci_parity.py` keeps that table equal to
`ci-green.needs`. The PR body must list the tiers run and skipped.

The full suite, one app, one package, or the cross-package contracts, when you
want them by hand:

```bash
uv run pytest                        # everything
uv run pytest -n auto                # the same suite, across CPU workers
uv run pytest apps/cli               # one app
uv run pytest packages/core          # one package
uv run pytest tests/contract         # cross-package contracts
uv run pytest tests/scripts          # dev launcher
```

`-n auto` is opt-in per invocation (pytest-xdist); it is not an `addopts`
entry, so a plain `uv run pytest` still runs one worker. `auto` is one worker
per visible CPU, which overstates a quota-limited container: `nproc` can
report the host's cores while the cgroup allows a fraction of them. On a
machine that shares its CPUs, or in such a container, name the count instead —
`uv run pytest -n 4`, or `-n auto --maxprocesses 2` for a two-core quota. The
suite is in-memory and each xdist worker is its own process, so the seven
`conftest.py` files' module-level state and `monkeypatch` fixtures stay
isolated. CI's `test` job runs with `-n auto` and keeps every `--cov*` flag;
the measured serial and parallel wall clocks are in
[the testing notes](architecture/testing.md#commands-reference).

Tests use **pytest** with **pytest-asyncio** (strict mode) and run entirely
in-memory — no running server required. Tests live next to the package they
cover.

The pre-PR procedure is not "run everything". It is the `--changed` (fast)
tier in [`.agents/workflows/test.md`](../.agents/workflows/test.md) — run
`--default` (adds repo-wide `mypy`, Studio units/build/bundle budget, and the
site build) before asking for merge review. The `--full` tier — along with
the browser e2e suite, Tauri, and dependency audits — is CI's job and is not
asked of anyone before they open a pull request.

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

## Performance & render budgets

See [Testing](architecture/testing.md#cold-open-budget) for the cold-open study budget (`test_perf_cold_open.py`) and Studio render budget (`StudioContext.test.tsx`).

## Test Coverage

The `test` job is the authoritative Python gate. Pytest runs on Python **3.10,
3.11, and 3.12** with coverage on, and pytest-cov enforces
`[tool.coverage.report] fail_under` (89) from `pyproject.toml` — so a pull request that
drops the combined number fails in a job that needs no secret, a fork's pull
request included. Measured on 2026-11-21: **89.52%** (16,467 statements, 1,726
missed), so the gate has little slack.

The floor is a ratchet. On every pull request, `scripts/coverage_floor.py`
compares `fail_under` in `pyproject.toml` with the base branch and fails when the
head value is lower. Raise `fail_under` as coverage improves; never lower it to
unblock a change.

[Codecov](https://codecov.io/gh/alehar9320/agentic-odi) stays the reporting
surface, not the gate. The 3.12 job writes a per-distribution table to the job
summary and uploads `coverage.xml` with the `CODECOV_TOKEN` secret under the
`python` flag. A run without the secret (a fork, or Dependabot) skips the upload
and says so in the log and the job summary instead of passing silently; an
attempted upload that fails does fail the job (`fail_ci_if_error: true`).
`codecov.yml` keeps a **90%** project target with a 1% dip — the same **89%**
minimum pytest enforces — and scopes that status to the `python` flag, so the
Studio's lower number cannot turn it red. Patch status is informational while
new code lands.

The Studio is gated separately. `npm run test:coverage` runs Vitest with the V8
provider, writes `apps/studio/coverage/lcov.info`, and fails the `studio` job
below statements **83%**, branches **75%**, functions **83%**, and lines **83%**.
Measured on 2026-11-21: 83.3%, 75.9%, 83.5%, 83.4%. The lcov file is
uploaded to Codecov under the `studio` flag, also non-blocking — the Vitest
thresholds are what gate the merge.

Reproduce both reports locally:

```bash
# Python: the combined number CI sees
uv run pytest \
  --cov=agentic_odi_cli \
  --cov=agentic_odi_connectors \
  --cov=agentic_odi_core \
  --cov=agentic_odi_mcp_server \
  --cov=agentic_odi_studio_api \
  --cov-report=term-missing \
  --cov-report=xml:coverage.xml

# Studio
npm --prefix apps/studio run test:coverage
```

> [!NOTE]
> Codecov's project status covers the Python packages. `apps/studio/` reports
> under its own flag, and test directories stay excluded in `codecov.yml`.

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

Every test file and the source it exercises, generated from the test tree rather
than maintained by hand, lives on the [test coverage map](test-coverage.md) page.
`uv run python scripts/coverage_map.py --check` fails CI when that table drifts
from the repository; `--write` regenerates it.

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
