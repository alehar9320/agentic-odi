---
title: Deployment
blurb: The project site, the hosted server, and the Worker.
nav_group: Operate
nav_order: 0
slug: deployment
---

# Deployment

## Project Site (GitHub Pages)

The static site in `website/` is published to
**[https://alehar9320.github.io/agentic-odi/](https://alehar9320.github.io/agentic-odi/)**
by [`.github/workflows/pages.yml`](../.github/workflows/pages.yml).

- A push to `main` runs the website tests, builds `_site` from `website/`, and
  deploys the artifact with `actions/deploy-pages`.
- The same tests run on every pull request in the `website` job of
  [`.github/workflows/ci.yml`](../.github/workflows/ci.yml), whose result feeds the
  required `CI green` check, so a failing page cannot merge. `website/tests/test_ci_required.py`
  pins that wiring — the job runs the suite, carries no `continue-on-error`, and gates
  both `CI green` and this deploy.
- No site build output is committed; CI generates `_site` on every push.
- `workflow_dispatch` republishes the site from the Actions tab without a code
  change.
- Pages is configured with the "GitHub Actions" source, so there is no
  `gh-pages` branch. Removing `pages.yml` stops all publishing and the site
  returns 404.
- The `github-pages` environment only allows deployments from `main`.

### The sample workspace

The site's primary call to action on the landing page points at
**`website/sample/index.html`**, a read-only sample workspace served at
`/sample/`. It is generated from `website/content/sample-study.json` by
`website/tools/build_sample.py` and committed, so it is part of the deployed
artifact and keeps working when the API is down.

- Regenerate it after editing the fixture or the template:
  `uv run python website/tools/build_sample.py`.
- `uv run python website/tools/build_sample.py --check` fails when the committed
  page disagrees with a fresh render; `test_content_sync.py` runs the same
  comparison, so the page cannot drift from the fixture.
- The page is self-contained: no external font, script, image, or stylesheet.
  `test_content_sync.py` greps the committed file for an external reference, so
  the no-network rule is enforced rather than promised.
- Every row carries a sample marker, and every numeral on the page is read from
  the fixture — the build refuses to publish a number the fixture does not
  contain.

## Hosted MCP Server

The server is deployed via **[Horizon Prefect](https://www.prefect.io/horizon)**,
Prefect's managed infrastructure for hosting MCP-compatible agents.

## Test Chat (UI)

Interact with the deployed agent directly in your browser:

> **[https://horizon.prefect.io/alhase/servers/agentic-odi/chat](https://horizon.prefect.io/alhase/servers/agentic-odi/chat)**

## MCP Server Endpoint

Integrate via the MCP protocol at:

> **[https://agentic-odi.fastmcp.app/mcp](https://agentic-odi.fastmcp.app/mcp)**

> [!IMPORTANT]
> **Authentication is required** to access the MCP server endpoint. Please reach
> out to the maintainers to obtain the necessary credentials before connecting a
> client.

### Running the MCP server locally

`python -m agentic_odi_mcp_server` listens on port 8000. Override it with
`--port` or `AGENTIC_ODI_MCP_PORT` (the flag wins), so a second instance can run
beside `scripts/dev.py` without a port clash:

```bash
AGENTIC_ODI_MCP_PORT=8010 python -m agentic_odi_mcp_server
python -m agentic_odi_mcp_server --port 8020
```

## Hosted Studio

The Living Studio SPA is deployed to Cloudflare Workers:

| Environment | URL |
|---|---|
| Production (`main`) | **[https://agentic-odi.alehar.workers.dev/](https://agentic-odi.alehar.workers.dev/)** |
| Pull request preview | Posted automatically by the `Deploy Worker` workflow as a PR comment |
| Fallback preview (static SPA) | Posted by the `Studio fallback preview` workflow as a PR comment or in the run summary when Netlify secrets exist |

Production deploys from GitHub Actions
([`.github/workflows/deploy-worker.yml`](../.github/workflows/deploy-worker.yml))
on pushes to `main` that change Worker inputs (`apps/studio/**`,
`infra/cloudflare/**`, `wrangler.jsonc`, or
`.github/workflows/deploy-worker.yml`), or on manual `workflow_dispatch` from
`main`.
The Worker is `agentic-odi`; keep `name` in `wrangler.jsonc` aligned with the
Worker in the dashboard. Pull request previews are created with Cloudflare Worker
Previews and are ephemeral: the workflow's PR comment is the source of truth, so
do not copy a preview URL into docs. The hosted UI loads and works without a
backend: chat answers from the browser BFF and captures are kept in the browser
local store (IndexedDB when available; in-memory for the session otherwise).
Live MCP data needs the sidecar tunnel described below.

## Component Visual Review (Chromatic)

Every `*.visual.test.tsx` file in `apps/studio` renders one component state in a
real Chromium browser. The `Chromatic` workflow
([`.github/workflows/chromatic.yml`](../.github/workflows/chromatic.yml)) runs
those tests on branch pushes that change `apps/studio` and publishes the
snapshots to **[Chromatic](https://www.chromatic.com/)**. Pushes that change
nothing under `apps/studio` are skipped with a passing check. Reviewers compare
the pixels, approve or reject the change in Chromatic, and the approved build
becomes the baseline for the next comparison.

### Project setup

The project is linked to `alehar9320/agentic-odi` (app id
`6add05ad03e0b1f6aeda07ad`), and the **`CHROMATIC_PROJECT_TOKEN`** repository
secret holds its project token, so the workflow publishes with no manual step.
The first build, published from the CLI, holds the two `FailurePanel`
snapshots:
[build 1](https://www.chromatic.com/build?appId=6add05ad03e0b1f6aeda07ad&number=1).

To rotate the token, generate a new one in **Manage → Project token** and run
`gh secret set CHROMATIC_PROJECT_TOKEN`. No code change is involved.

### What CI does

| Event | Result |
|---|---|
| Push to `main` that changes `apps/studio` | Publishes a TurboSnap build and auto-accepts it, so `main` becomes the baseline |
| Push to any branch that changes `apps/studio` | Publishes a TurboSnap build and reports its status against that commit |
| Push that changes nothing under `apps/studio` | Skips the browser run and calls `chromatic --skip`: 0 billed snapshots, and the commit is marked as passed |
| Free-plan quota exhausted (CLI exit 11) | Warns, calls `chromatic --skip` so the commit check passes, and notes the pause in the job summary; testing resumes at the next billing cycle |
| Push from Dependabot | Stops at the token check with a notice: Dependabot runs cannot read repository secrets |
| Pull request from a fork | No build; the workflow runs in this repository and never sees a fork branch |
| Missing token in any other run | The job fails rather than passing without publishing |

The workflow triggers on `push` rather than `pull_request`, which is
Chromatic's recommendation: GitHub builds pull_request runs from an ephemeral
merge commit, so the diff would include everything merged into `main` since the
branch point. It is also what TurboSnap needs. Chromatic still reports its
**UI Tests** status on the pull request that contains the commit. Pushes to
`main` are compared with the previous commit, feature branches with their
merge-base against `main`; if either comparison cannot run, the workflow
publishes the build instead of skipping it.

To stop a visual change from merging before someone looks at it, add **Visual
tests (Chromatic)** and Chromatic's **UI Tests** to the required status checks
for `main` (Settings → Rules → Rulesets). Unreviewed changes then keep the pull
request red until they are approved in Chromatic.

> [!NOTE]
> `apps/studio/package.json` overrides the transitive `storybook` version that
> `@chromatic-com/vitest` pins, to a release without the dev-server advisory that
> `npm audit` reports as critical. This project never runs a Storybook dev
> server; the override only patches the archive build Chromatic does internally.
> Revisit it when the plugin adopts a newer Storybook.

### Staying inside the free plan

Chromatic bills `tests × builds × browsers × modes` (visual snapshots), and
the free plan includes **5,000 billed snapshots per month** with Chromium only.
When the allowance is used up, review and testing pause until the next billing
cycle, with no overage charge on Free.

| Choice | Where | Why |
|---|---|---|
| TurboSnap for Vitest | `apps/studio/chromatic.config.json` (`onlyChanged`, `externals`) and `vitest.visual.config.ts` (`turboSnap`) | Captures only tests whose Vite module graph changed; unaffected tests are copied at 0.2 billed snapshots each, and a build with no affected test is bypassed at 0. Changes to `public/**` or the visual config are `externals`, so they force a full retest instead of being missed. |
| Non-Studio pushes skipped | `.github/workflows/chromatic.yml` (`--skip`) | A push with no `apps/studio` change runs `chromatic --skip` for 0 billed snapshots and still marks the commit passed. |
| Browser mode only picks up `*.visual.test.tsx` | `apps/studio/vitest.visual.config.ts` | The jsdom unit tests never bill a snapshot; adding a component to visual review is one explicit new file. |
| One Chromium instance, one viewport | same file | No browser or viewport matrix multiplying each test. |
| Animations paused at their end frame | same file (`pauseAnimationAtEnd`) | Shimmer and fade-in components do not diff on capture timing. |

The suite has **22 tests across 9 files** (2026-12-27), so a full-capture build
costs 22 billed snapshots (tests × 1 browser × 1 viewport × 0 extra modes).
Before TurboSnap, 5,000 ÷ 22 ≈ 227 full builds per month, about 7.5 per day,
which agent branches pushing several commits each exhausted within days. With
TurboSnap, a change that affects one test costs `1 + 21 × 0.2 = 5.2` billed
snapshots; a build whose changed files are in no test's dependency graph is
bypassed for 0. The worst case stays 22 for a shared theme or style change.
Keep new visual test files focused on the states that matter rather than every
prop permutation.

`apps/studio/chromatic.config.json` auto-accepts changes on `main` (so the
default branch updates its baseline without a manual review) and exits zero on
visual changes elsewhere, so the job itself reports success while the review
lands in Chromatic's **UI Tests** check. Rendering errors still fail the job.
The workflow treats Chromatic CLI exit code 11 (`ACCOUNT_QUOTA_REACHED`) as a
quota pause: it warns, marks the commit skipped with `--skip`, and exits green
so a paused free plan does not leave pull requests with a failing check. Set a
custom usage alert in Chromatic (Billing → Alerts, for example at 4,000 billed
snapshots) for an early warning before the pause.

### Commands

```bash
# Capture archives; needs Chromium locally (npx playwright install chromium)
npm --prefix apps/studio run test:visual

# Upload the archives captured above
CHROMATIC_PROJECT_TOKEN=... npm --prefix apps/studio run chromatic

# Skip a build without billing snapshots; the commit is marked as passed
CHROMATIC_PROJECT_TOKEN=... npm --prefix apps/studio run chromatic -- --skip
```

### Adding a component

1. Create `apps/studio/src/components/<Name>.visual.test.tsx`.
2. Render the state you want reviewed, importing `../styles/theme.css` so the
   snapshot uses the real theme.
3. Call `configure({ title: "<Name>" })` from `@chromatic-com/vitest` if the
   derived name is not the component name.
4. Add one test per state worth reviewing. Automatic snapshots are captured at
   the end of each test; use `takeSnapshot("name")` for a mid-test state.

## Living Studio on a Free Cloudflare Worker


Workers Containers — the only way to run the Python sidecar entirely on
Cloudflare — requires the Workers Paid plan. On the free plan, the Worker serves
the built SPA as Workers Static Assets and proxies `/api/*` to the sidecar
through a free, account-less
[Cloudflare Quick Tunnel](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

`wrangler.jsonc` publishes `apps/studio/dist` with SPA fallback and runs the Worker
first for `/api/*`; `infra/cloudflare/worker.ts` forwards those calls to the
`SIDECAR_URL` secret. The browser only talks to the Worker origin, so the
sidecar's CORS list is not involved.

### Why GitHub Actions builds the Worker

Cloudflare Workers Builds gives the free plan **3,000 build minutes per month**,
with one concurrent build and a 20-minute timeout. Every push to `main` and to
every non-production branch with Preview Builds enabled spends from that one
pool, so frequent topic-branch pushes can drain it. Worker requests are a
separate quota: the free plan includes **100,000 requests per day**, and moving
the build does not change it.

The repository builds and uploads the Worker from GitHub Actions instead
([`.github/workflows/deploy-worker.yml`](../.github/workflows/deploy-worker.yml)).
Standard GitHub-hosted runners are free for public repositories, so the deploy
workflow adds no cost. A private fork on GitHub Free instead gets an included
monthly compute allowance (2,000 minutes on a standard Linux 2-core runner at
the current rate), so keep the repository public to stay at zero cost.

| Resource | Free allowance | Used by this setup |
|---|---|---|
| Cloudflare Workers Builds | 3,000 minutes/month, 1 concurrent | **0** — Workers Builds is disconnected below |
| Cloudflare Worker requests | 100,000 requests/day | Production and preview traffic while the Worker is visited |
| GitHub Actions standard runners | Free for public repositories | `Deploy Worker` builds and uploads only when Worker inputs change |

Production deploys only run on pushes to `main` that change the inputs the
Worker ships (`apps/studio/**`, `infra/cloudflare/**`, `wrangler.jsonc`, or
`.github/workflows/deploy-worker.yml`) or on manual `workflow_dispatch` from
`main`. Pull request preview builds check those same Worker inputs before
installing or building, so Python, docs, and website-only changes do not start a
build (while closed pull requests still run the lightweight cleanup check so a
preview whose Worker changes were reverted before closure is still deleted). A
pull request from a fork, or a Dependabot run, cannot read repository secrets,
so it skips the preview with a notice instead of failing.

> [!IMPORTANT]
> Disconnecting Workers Builds is a dashboard change no workflow can make.
> Until it is done, Cloudflare still builds every push to `main` and every
> enabled preview branch, which keeps spending the 3,000-minute allowance and
> double-deploys production. Do the one-time setup below before relying on the
> workflow.

### One-time setup: GitHub Actions deploys the Worker

1. Create a Cloudflare API token with the **Edit Cloudflare Workers** template
   (Cloudflare dashboard → **My Profile** → **API Tokens** → **Create Token**)
   and copy the account ID from **Workers & Pages**.
2. Store both as GitHub Actions repository secrets:

   ```bash
   gh secret set CLOUDFLARE_API_TOKEN
   gh secret set CLOUDFLARE_ACCOUNT_ID
   gh secret list
   ```

3. Disconnect Cloudflare Workers Builds so it stops building the same pushes:
   **Workers & Pages** → `agentic-odi` → **Settings** → **Builds** →
   **Disconnect**. The Worker and its deployments stay intact; only automatic
   Cloudflare builds stop.
4. If you keep Workers Builds connected for now as a fallback, at least turn off
   **Settings** → **Build** → **Branch control** → **Enable Preview Builds**, and
   set **Build watch paths** to the four Worker inputs above. That stops
   topic-branch pushes from draining the monthly allowance, but `main` pushes
   still spend Cloudflare build minutes until you disconnect.
5. Dispatch `Deploy Worker` on `main` (`gh workflow run deploy-worker.yml --ref main`,
   or **Actions → Deploy Worker → Run workflow**), or push a commit to `main`
   that changes a Worker input, and confirm the workflow finishes green and
   `GET /api/deploy` reports that commit. A new entry in the Worker's **Builds**
   tab means Workers Builds is still connected.

A missing secret fails the production deploy with a message naming both secrets.
On a pull request the workflow only posts a notice and skips the preview, so an
unconfigured repository does not turn every PR red.

### Model endpoints in hosted mode

The Worker's content-security policy lets the page call a curated set of model
providers — OpenAI, Anthropic, Google, and localhost — plus whatever origins the
`LLM_ORIGINS` secret lists. A person who configures another provider (OpenRouter,
Groq, Azure, a self-hosted gateway) is not left guessing: the Studio says the
hosted page cannot call that origin, names it, and points at the model settings.

```bash
# Allow a provider the curated list does not cover. The value is the provider's
# origin — scheme and host, no path — comma or space separated.
npx wrangler secret put LLM_ORIGINS
npx wrangler deploy
```

`GET /api/capabilities` carries the same origin list the header enforces
(`llm_origins`), so the page can explain a refusal in Settings before the first
call fails; when the browser does refuse a call, its
`securitypolicyviolation` names the origin and the Studio repeats the sentence in
chat. Local canvas data, memory, and the deterministic assistant keep working,
because only the model was refused. Set `LLM_ORIGINS` rather than loosening the
policy by hand — the header and the manifest are generated from the one list.

On a page with no sidecar (the Worker-only deployment), Settings → Model switches
to a browser-only mode. The Base URL and Model fields start empty rather than at
the localhost placeholder, the API key is a password field held in the tab's
memory and cleared when the tab closes, and Test connection checks the endpoint
before saving it. The key is kept in React settings state for this tab only;
`persisted()` strips it, so it never reaches localStorage, sessionStorage, or
the sidecar's key store. A private endpoint, or a public origin the Worker's
`llm_origins` does not list, is refused before any request, with the reason
shown beside the button. Until an endpoint is connected, the page says the
built-in assistant is in use; after a reload the endpoint and model persist but
the key does not.

```bash
# 1. Install the SPA dependencies; wrangler deploy runs the build from wrangler.jsonc
npm --prefix apps/studio ci

# 2. Terminal A — MCP server (:8000) + sidecar (:8100)
python scripts/dev.py

# 3. Terminal B — free public URL for the sidecar (no account required)
cloudflared tunnel --url http://127.0.0.1:8100
# copy the https://<random>.trycloudflare.com URL it prints

# 4. Store the URL on the Worker, then deploy
npx wrangler secret put SIDECAR_URL   # paste the trycloudflare URL
npx wrangler deploy
```

The deploy settings live in `.github/workflows/deploy-worker.yml` instead of the
Cloudflare dashboard:

| Setting | Value |
|---|---|
| Trigger | Push to `main` (Worker inputs), `pull_request` to `main` (preview builds only when Worker inputs change; cleanup on `closed`), or `workflow_dispatch` on `main` |
| Install command | `npm --prefix apps/studio ci` |
| Build command | `npm --prefix apps/studio run build`, run by Wrangler from `wrangler.jsonc` `build.command` |
| Deploy command (production) | `npx wrangler deploy --var COMMIT_SHA:$(git rev-parse HEAD) --var BUILD_ID:$(git rev-parse --short HEAD)` |
| Preview command | `npx wrangler preview --name pr-<number> --json` |
| Cloudflare Workers Builds | Disconnected — no Cloudflare builds or build minutes |

Wrangler is pinned by `WRANGLER_VERSION` in the workflow; Worker Previews need
Wrangler 4.135.0 or later.

A Worker has no run command: the Worker script runs on Cloudflare. Set `name` in
`wrangler.jsonc` to the Worker you created before the first deploy.

### Deploying by hand

`npx wrangler deploy` bundles on your machine and uploads directly, so it also
spends zero Cloudflare build minutes. It overwrites the production Worker unless
you name an environment or a Preview, so use it deliberately:

```bash
npx wrangler login                  # once; confirm with npx wrangler whoami
npx wrangler dev                    # local only: zero build minutes, zero live requests
npx wrangler deploy --var COMMIT_SHA:$(git rev-parse HEAD) --var BUILD_ID:$(git rev-parse --short HEAD)
npx wrangler preview --name pr-123  # a Preview, never production
```

Keep the `--var` flags on a manual production deploy: `GET /api/deploy` reports
`unknown` without them and the hosted probe fails.

### Which release is live

`GET /api/build` answers `{"version": "<tag>"}`, read from `vars.RELEASE_VERSION`
in `wrangler.jsonc`. The Worker replies before the sidecar proxy, so a deployment
without a tunnel still identifies itself, and any other method gets a 405 with
`Allow: GET`. The body carries nothing but the version: no environment values,
and never a deploy timestamp, so two deploys of one tag report the same string.

`RELEASE_VERSION` is a release-please `extra-files` entry (`{"type": "generic",
"path": "wrangler.jsonc"}`), bumped by the `// x-release-please-version` marker on
its line, so a release PR carries the new value and no manual edit is needed.
`scripts/check_version_parity.py` still covers the miss: it names `wrangler.jsonc`
when the declared value drifts from `.release-please-manifest.json`.

```bash
curl -s https://agentic-odi.alehar.workers.dev/api/build
uv run python scripts/check_version_parity.py
```

### Is the deployed first run keeping its promises?

`GET /api/build` answers with a tag, and two deploys of one tag answer the same — which is
why it cannot tell you whether the merge you are waiting for landed. `GET /api/deploy`
answers that: `{"build_id", "commit", "entry"}`, where `entry` is the bundle this Worker's
own asset shelf serves, read from the asset rather than echoed from a var.

```bash
curl -s https://agentic-odi.alehar.workers.dev/api/deploy
```

The two identity fields default to `"unknown"` in `wrangler.jsonc`. They fill in when the
deploy command passes them: the `Deploy Worker` workflow passes them on every production
deploy, and the manual command is:

```
npx wrangler deploy --var COMMIT_SHA:$(git rev-parse HEAD) --var BUILD_ID:$(git rev-parse --short HEAD)
```

The `Deploy Worker` workflow also polls the production `/api/deploy` route after each deploy
and fails unless it reports the commit just built.

`scripts/verify-hosted-first-run.sh` asks the deployed host the questions the README makes
on a visitor's behalf. It polls the production URL first, so a deploy that has not finished
landing is never read as a broken one, and then prints one dated line per promise:

| Promise | What it protects |
|---|---|
| `local data is advertised`, `local memory is advertised`, `the deterministic assistant is advertised` | the capabilities a sidecar-less visitor is told work |
| `a job write falls back in a code the browser understands`, `the canvas falls back in a code the browser understands` | a 502 whose `error.code` is `sidecar_unavailable`. `mcp_unreachable` is a different product: it is the body that stops the browser serving the capabilities it just advertised (#491) |
| `the entry page names its bundle` | a served page that names an `assets/index-*.js` at all |
| `the served bundle belongs to the deploy that claims it` | a Worker that moved while the page stayed cached against the previous bundle |
| `the deploy reports this commit` | a merge that reached `main` but not the branch that deploys — how #492 and #609 went unnoticed on 2026-11-01 |

A `FAIL` prints the response body it got, not just an exit code, and a deploy that reports
`unknown` for its commit fails with the `wrangler deploy` line above so the missing wiring is
named. Run it by hand, or let the `hosted-first-run` job run it: `schedule` (Sunday 06:00 UTC,
alongside `updater-e2e`) and `workflow_dispatch`, never as a pull-request gate. The job sits
outside `ci-green`'s `needs:` because a broken deploy is news about the deploy, not about the
pull request that happened to share the branch. Its dated lines are printed in the job log and
kept as the `hosted-first-run-log` artifact on failure.

Pass this URL only ever counts as informational: `--base-url` exists so the checks can be
exercised against a stub in `tests/scripts/test_verify_hosted_first_run.py`, and any target
other than production prints `NON-PRODUCTION TARGET`. A preview URL is ephemeral and is never
evidence that the hosted first run works.

### Pull request previews

The `Deploy Worker` workflow creates one Cloudflare Worker Preview per pull
request (`pr-<number>`), comments its URL on the PR, and updates that same
comment on later pushes. It runs only for pull requests from this repository
that touch Worker inputs; fork pull requests and Dependabot runs cannot read
repository secrets and skip the preview with a notice. When Cloudflare cannot
run, the [Netlify fallback below](#fallback-previews-when-cloudflare-is-unavailable)
serves a static preview on the same topic branches:

1. Push to a topic branch or open a pull request that changes the Studio or the
   Worker.
2. Wait for **Deploy Worker / Deploy PR preview** and open the URL in its
   comment. The URL is ephemeral; do not copy it into docs.

Worker Previews are created with `npx wrangler preview --name pr-<number>`, not
Workers Builds, so they spend no Cloudflare build minutes. `wrangler.jsonc`
must keep a `previews` block, even an empty one: `wrangler preview` fails with
"Your Wrangler configuration is missing a `previews` block" without it. Assets
and compatibility settings stay at the top level, so `"previews": {}` is enough
while Previews need no extra settings. If a future Preview needs vars or
bindings, add them under `previews` with Preview-safe values. The workflow
passes `COMMIT_SHA` and `BUILD_ID` to the Preview with `--var`.

Previews do not inherit production settings. The SPA loads from a Preview, but
`/api/*` returns `502 SIDECAR_URL is not configured` until a preview-specific
`SIDECAR_URL` secret is configured:

```bash
npx wrangler preview secret put SIDECAR_URL --name pr-123
```

Set a shared secret once for new Previews with
`npx wrangler preview base-config secret put SIDECAR_URL`. When `--name` is
omitted it defaults to the current git branch. If the PR comment is missing,
paste the URL into the PR's **Deployment** section.

When the pull request closes, the `Delete closed PR preview` job runs
`npx wrangler preview delete --name pr-<number> --skip-confirmation` so closed
Previews do not accumulate. Previews are public by default; do not put private
content in one.

> [!NOTE]
> The sidecar runs on your machine, so the Worker only works while
> `python scripts/dev.py` and the Quick Tunnel are running. Quick Tunnel URLs
> change on every restart — update the secret with
> `npx wrangler secret put SIDECAR_URL`. Chat also needs a reachable
> OpenAI-compatible endpoint in the Studio's **Settings**; the canvas, job map,
> and impact simulation work without one.

### Fallback previews when Cloudflare is unavailable

Cloudflare can be unavailable while its free quota resets: the 3,000 Workers
Builds minutes are spent, the 100,000 daily Worker requests are spent, or the
Cloudflare secrets are not configured. `Studio fallback preview`
([`.github/workflows/preview-studio.yml`](../.github/workflows/preview-studio.yml))
builds the static Studio SPA on GitHub Actions and uploads it to **Netlify
Free** as a draft preview. It makes no Cloudflare builds and no Worker requests.

- A push to any branch except `main` that changes `apps/studio/**` or the
  workflow builds a preview. It uses the alias `pr-<number>` when the branch has
  an open pull request, otherwise `br-<branch>`.
- Opening or reopening a pull request builds the same preview.
- `workflow_dispatch` builds one for the selected branch.
- The URL is posted as one sticky PR comment, `## Studio fallback preview
  (Netlify)`, updated on each push. A branch with no pull request gets the URL
  in the workflow run summary and a notice.
- The preview is static: `/api/*` answers 404, so live sidecar data, connectors,
  and the sidecar model proxy are not available there. The page still opens and
  works in browser-local mode: local canvas data and memory, the deterministic
  assistant, and a directly configured public model endpoint. The SPA rewrite
  rule keeps deep links working.
- Preview URLs are public to anyone who has the link. Netlify retains the
  draft deploys; do not rely on the URL after the pull request closes.

| Resource | Free allowance | Used by this fallback |
|---|---|---|
| Netlify Free plan | 300 credits/month | Draft preview deploys cost **0 credits** |
| Netlify bandwidth | 20 credits per GB | Preview page and asset loads only |
| Netlify web requests | 2 credits per 10,000 requests | Preview page and asset requests only |
| Netlify build minutes | Not used | **0** — GitHub Actions builds the SPA |
| GitHub Actions standard runners | Free for public repositories | Build and upload only when Studio inputs change |

Netlify Free has a hard credit limit (300 credits/month). If preview traffic
reaches it, Netlify pauses its sites and asks for an upgrade to restore them;
this does not touch Cloudflare production. Share preview links only with
reviewers, and do not add a payment method: with the free plan's hard cap,
there is nothing to charge. Keep the repository public so GitHub Actions
standard runners stay free.

> [!IMPORTANT]
> The fallback needs two repository secrets and a Netlify site; no workflow can
> create them. Until they exist, `Studio fallback preview` skips with a notice
> instead of failing, and Cloudflare previews remain the only previews.

#### One-time setup: Netlify fallback preview

1. Create a free Netlify account and a site for previews (the site can be
   empty): **Add new site** → **Deploy manually**, or:

   ```bash
   npx --yes netlify-cli@27.33.0 login
   npx --yes netlify-cli@27.33.0 sites:create --name agentic-odi-preview
   ```

   Copy the site ID from **Site configuration** → **General** → **Site ID**.
2. Create a personal access token: **User settings** → **Applications** →
   **Personal access tokens** → **New access token**.
3. Store both values as GitHub Actions repository secrets:

   ```bash
   gh secret set NETLIFY_AUTH_TOKEN
   gh secret set NETLIFY_SITE_ID
   gh secret list
   ```

4. Push a commit to a topic branch that changes `apps/studio/**` and open its
   pull request. Confirm **Studio fallback preview / Deploy static fallback
   preview** finishes green and comments the preview URL.

Fork pull requests and Dependabot runs cannot read repository secrets, so they
skip the fallback preview. A topic branch created before this workflow exists
gets the preview after it merges or rebases `main`.

## Desktop updater signing keys

The updater key pair authenticates release artifacts so an installed app can
verify that an auto-update genuinely came from you. The **public** key is
embedded in `apps/studio/src-tauri/tauri.conf.json` (`plugins.updater.pubkey`) and is
safe to commit. The **private** key must never be committed, logged, printed in
CI, or attached to a build artifact.

1. **Generate a key pair** (only if you need a new one). Leave `-p ""` for a
   passwordless key, or pass a password and remember it:

   ```bash
   npm --prefix apps/studio run tauri signer generate -- -w ./living-studio.key -p "" -f
   ```

   This writes `living-studio.key` (private, `0600`) and `living-studio.key.pub`
   (public).

2. **Paste the public key** into `apps/studio/src-tauri/tauri.conf.json`:

   ```jsonc
   {
     "plugins": {
       "updater": {
         "endpoints": ["https://github.com/alehar9320/agentic-odi/releases/latest/download/latest.json"],
         "pubkey": "<contents of living-studio.key.pub>"
       }
     }
   }
   ```

3. **Store the private key outside the repository** (the repo root is
   git-tracked; a sibling directory is not), with restricted permissions:

   ```bash
   mkdir -p ~/repos/agentic-odi-keys && chmod 700 ~/repos/agentic-odi-keys
   mv living-studio.key ~/repos/agentic-odi-keys/
   chmod 600 ~/repos/agentic-odi-keys/living-studio.key
   ```

   Move it to a long-term secret store (password manager, 1Password/Bitwarden/
   Vault, or a private encrypted backup) when you decide where that lives.
   Losing it means future releases can no longer be signed for existing
   installs.

4. **Add the private key as a GitHub Actions secret** (Settings → Secrets and
   variables → Actions → New repository secret), or via the CLI:

   ```bash
   gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/repos/agentic-odi-keys/living-studio.key
   gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD --body ""   # only if you set a password
   ```

5. **Verify** the secrets exist (values are never displayed):

   ```bash
   gh secret list
   ```

6. **Rotate** by repeating steps 1–4, then publishing a release signed with the
   new key. Existing installs still verify against the public key compiled into
   their binary, so keep the old private key usable and publish the new public
   key ahead of the cut-over.

> [!CAUTION]
> If the private key leaks, treat auto-updates as compromised: generate a new
> pair, rotate the Actions secret, and publish a freshly signed release.
