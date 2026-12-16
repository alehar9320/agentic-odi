# Testing

## Tiers (pre-PR)
See [`.agents/workflows/test.md`](../../.agents/workflows/test.md):
- `--changed` — PR bar. Runs every required CI check that is a function of the diff.
- `--default` — merge-review bar. Adds repo-wide `mypy`, Studio units/build/bundle budget, and the site build.
- `--full` — CI's responsibility (the local matrix; e2e, Tauri, and the audit stay CI-only).

```bash
uv run python scripts/verify.py --changed
uv run python scripts/verify.py --default
uv run python scripts/verify.py --full
```

The full tier is CI's responsibility and is not asked of anyone before they
open a pull request. The commands below are the reference for what each tier
wraps.

### What the gate covers

`scripts/verify.py` declares, in `CI_JOB_COVERAGE`, which tier covers each job
in `ci-green.needs`, and lists the rest in `CI_ONLY_REASONS` with the reason
they cannot run locally (the dependency audit needs the network; smoke boots
both services; contrast and e2e need Chromium; `tauri-*` need the Rust
toolchain and the webview libraries). It prints that table on every run.
`tests/scripts/test_verify_ci_parity.py` fails when the declaration and
`.github/workflows/ci.yml` disagree, so adding a required job is a two-file
change with a recorded decision, not a silent gap.

A diff that selects no check is a failure. The gate used to print `PASSED`
having run nothing for a studio-only or website-only diff.

## Commands (reference)

```bash
uv run pytest                       # all packages + root contract/launcher tests
uv run pytest -n auto               # the same suite, distributed across CPU workers
uv run pytest packages/core         # one package
uv run pytest tests/contract        # MCP contract only
uv run mypy apps brand packages
uv run ruff check .
uv run ruff format --check .
uv run bandit -c pyproject.toml -r apps packages
uv run bandit -c pyproject.toml -r website/
```

`-n auto` is an explicit, opt-in flag (pytest-xdist), never an `addopts`
entry, so a plain `uv run pytest` still runs one worker. CI's `test` job runs
the suite with `-n auto` and keeps every `--cov*` flag, so `coverage.xml` is
still produced and uploaded.

`auto` means one worker per visible CPU, which is the wrong number in a
CPU-quota-limited container: `nproc` can report the host's cores while the
cgroup allows a fraction of them, and oversubscribing makes the run slower than
serial. Name the count instead — `uv run pytest -n 4` — when the machine is
shared, and keep `-n auto` for CI's dedicated runner.

Measured on a 4 vCPU container at this head on 2026-12-02: serial 294 s,
`-n auto` (four workers) 89 s, and `-n auto` with CI's five `--cov*` flags
129 s — with identical counts every time (`3,842 passed, 1 xfailed`). Both
coverage runs combined correctly to `89.54%` — above the `fail_under = 89`
floor — and wrote the XML report, because pytest-cov merges the per-worker data
files.

One real order dependency surfaced when the suite first ran distributed, and it
was fixed rather than pinned to one worker: the live-registry contract tests
depended on `test_mcp_contract.py` having called `mcp_server.configure()` in the
same process. `tests/contract/conftest.py` now names a store for every test in
that directory, so the dependency no longer rests on collection order or worker
assignment.

Distributed runs also exposed a same-second backup-ordering bug: `recovery`
ranked `odi-<stamp>.db` above its own `odi-<stamp>-1.db` sibling when the two
mtimes tied (`.` sorts after `-`), so `prune_backups` could delete the snapshot
it had just written. `main` fixed that ordering in #1166 and pinned it with
`test_a_same_tick_pair_keeps_the_file_with_the_collision_suffix`, so nothing in
this change is owed to it; the numbers above were taken with that fix in place.

The suite is in-memory and each xdist worker is its own process, so the seven
`conftest.py` files' module-level state and `monkeypatch` fixtures stay
isolated.

The root `pyproject.toml` owns pytest, coverage, ruff, mypy, and bandit configuration. There is no per-package test configuration to keep in sync. Coverage floor is enforced in CI (`fail_under = 89`).

## Layout

Tests live next to their package (`packages/*/tests`, `apps/*/tests`). `testpaths` in the root `pyproject.toml` covers `apps`, `brand`, `packages`, `tests`, and `website`, so one `uv run pytest` collects all of them.

### The per-file map

Every test file and the one line it says about itself lives in
[the test map](../reference/test-map.md). It is generated from the files
themselves by `scripts/docs_index.py`, so a new test file appears there after
`--write` and a file with no description still appears, named, with `—`. The
rules below are what stays prose here.

### Broad `except` handlers

`tests/scripts/test_blind_excepts.py` walks `apps/` and `packages/` with `ast`
and fails on any handler that catches `Exception` (or `BaseException`, or
nothing) without a log call. A suppression that genuinely needs no log is named
in the test's `ALLOWED` baseline with a reason; that list is capped, and an
entry whose handler is gone fails, so it can only shrink.


### `apps/studio-api/tests/`

- `test_api.py` — health, config, and canvas bootstrap.
- `test_studio_api.py` — step and outcome passthrough.
- `test_studio_manual_crud.py` — local-backend CRUD from the SPA.
- `test_studio_mcp_data.py` — MCP-backed canvas hydration.
- `test_studio_chat_ui.py` — the `render_ui` local tool in the streaming loop.
- `test_studio_chat_branches.py` — branches of the streaming tool loop.
- `test_studio_brief.py` — onboarding brief reaches the model and the offline fallback.
- `test_studio_connectors.py` — connector registry add, remove, and health.
- `test_studio_connectors_router.py` — connector HTTP routes and catalog.
- `test_studio_memory.py` — conversation memory and recall.
- `test_studio_errors.py` — failures surface as considered errors, not log noise.
- `test_studio_observability.py` — the per-turn structured log line and its redaction.
- `test_studio_probes.py` — endpoint probing and LLM health classification.
- `test_studio_ui_spec.py` — catalog-driven UI validation.
- `test_studio_router.py` — passthrough responses from the Studio router.
- `test_app_spa.py` — static SPA fallback and the local server entrypoint.
- `test_boot_integrity.py` — the boot failure page, the idle checkpoint, and the clean shutdown that closes both stores.
- `test_openapi_contract.py` — the committed OpenAPI contract matches the live app, and the count of operations answering with an open object stays at or below a ratchet ceiling (60 today).
- `conftest.py` — shared `InMemoryRepository` fixtures.

The contract check is not just a test. `uv run python -m agentic_odi_studio_api.openapi --check`
regenerates the document from the running app and fails, naming the drifted
paths, when `apps/studio/openapi.json` is stale; `--write` refreshes it. CI runs
`--check` in the `docs` job, which is a required input to `CI green`. The SPA's
`src/api/schema.d.ts` is generated from that file by `npm run gen:api-types`, and
`src/api/contract.ts` asserts the hand-written interfaces in `src/types.ts`
satisfy the generated models, so `npm run typecheck` (the `studio` job) fails on
a renamed server field. A route change is one `--write`, one `gen:api-types`, and
whatever `contract.ts` then complains about — never a hand edit of the artifacts.

### `apps/cli/tests/`

- `test_cli.py`, `test_cli_edges.py` — root commands and their edge cases.
- `test_jobs_cli.py`, `test_steps_cli.py`, `test_desired_outcomes_cli.py`, `test_customer_outcomes_cli.py`, `test_evidence_cli.py` — one file per command group.
- `test_insight_commands.py` — `evaluate`, guidelines, and capabilities on the local backend.
- `test_backend.py`, `test_backend_edges.py`, `test_backend_selection.py` — local vs MCP backend selection and errors.
- `test_context.py` — the global backend context.
- `test_chat_cli.py`, `test_chat_runtime.py`, `test_chat_wizard.py` — chat command, interactive loop and handlers (including reasoning kept out of the answer, and the terminal-only `thinking…` hint), and first-run wizard.
- `test_connectors_cli.py`, `test_connectors_edges.py` — `connectors` subcommands and their edges.
- `test_onboard.py` — first-run onboarding signal extraction and gating.
- `test_update.py`, `test_update_command.py`, `test_update_edges.py`, `test_update_check.py` — update checks and installation.
- `test_profile.py`, `test_paths.py` — config/data directories and `--profile`.
- `test_persistence.py` — every entity survives a fresh repository.
- `test_data_export.py` — `data-export` writes a restorable JSON snapshot.
- `test_render.py` — table and JSON rendering.
- `test_mascot.py` — the CLI banner.
- `test_build_info.py` — the version string matches build metadata.
- `test_startup_perf.py` — import-time budget.

### `packages/connectors/tests/`

- `test_catalog.py` — preset catalog contents.
- `test_registry.py` — `connectors.json` persistence.
- `test_factory.py` — building a connector from a config.
- `test_config_path.py` — `AGENTIC_ODI_CONNECTORS_CONFIG` and the default path.
- `test_mcp_connector.py`, `test_rest_connector.py` — MCP and REST ingest.
- `test_mapping.py` — connector records mapped to evidence drafts.
- `test_http_client.py` — the shared HTTP client reads its pool, timeout, and retry settings from the environment.
- `test_rate_limit.py` — token-bucket ingest limits and environment configuration.
- `test_sink.py` — the in-process ingest sink and its rate gate.

### Root `tests/`

Checks that span the workspace rather than one distribution:

- `tests/contract/test_mcp_contract.py` — live FastMCP names, argument names, and required fields match `agentic_odi_core.contract.TOOL_SPECS`.
- `tests/contract/test_contract_snapshot.py` — the same contract, pinned: the declared `TOOL_SPECS`, the input schemas the live registry serves, and `odi_schema()` for the entities.
- `tests/contract/test_cli_contract.py` — the CLI local-handler keys are a subset of `TOOL_NAMES`.
- `tests/test_architecture.py` — the package diagram in the [architecture index](README.md#dependency-direction), the `[project] dependencies` each member declares, and the imports the source actually contains must all agree. It also checks the four groups inside `packages/core`: persistence imports no methodology, and every core module belongs to exactly one group ([the layer table](README.md#inside-packagescore)).
- `tests/test_worker_security_headers.py` — the Living Studio Worker sends its security headers.
- `tests/test_worker_error_origin.py` — every Worker-generated failure body carries `origin: "proxy"`, and no failure path bypasses the one factory.
- `tests/scripts/test_dev.py`, `test_dev_main.py` — `scripts/dev.py` startup, ports, signals, and shutdown.
- `tests/scripts/test_doc_check.py` — documentation drift: commands, paths, routes, env vars, and README layout.
- `tests/scripts/test_assistant_ui_ledger.py` — the assistant-ui ledger (issue #429): adopted rows cite a merged delivery and name an existing file, counts and the Living Studio projection match the rows.
- `tests/scripts/test_openapi_contract_ci.py` — the Studio OpenAPI drift check runs in CI and is enforced by `CI green`.
- `tests/scripts/test_pr_body_gate.py` — CI refuses a branch without a described pull request.
- `tests/scripts/test_release_instructions.py` — release-note section generation.
- `tests/scripts/test_version_sync.py` — the declared version matches the release.

### `brand/tests/` and `website/tests/`

- `brand/tests/test_brand_assets.py`, `test_generated_sources.py` — mascot art and generated brand sources.
- `website/tests/` — static site integrity (`test_site.py`), docs rendering (`test_docs_render.py`), content sync with the repo (`test_content_sync.py`, `test_generated.py`), OG art reproducibility (`test_make_og.py`), the design system (`test_design_system.py`), the Pages deploy (`test_pages_deploy.py`), and the CI wiring that runs this suite (`test_ci_required.py`).


`test_ci_required.py` is the contract that keeps the site from shipping on faith. It asserts the `website` job in `ci.yml` runs `uv run --directory website pytest tests/`, carries no `continue-on-error`, and is both a `needs:` entry and an enforced result in the `CI green` aggregate — the status check the `main-requires-ci-green` ruleset requires. It also asserts the Pages `deploy` job waits on the tested `build`. The wiring has regressed before: the site's checks once lived in a `feature/gh-pages`-only workflow that never ran for a pull request into `main` (402f0a5).

## Pinned Data

`tests/contract/test_contract_snapshot.py` pins the shape of the MCP contract with
`inline-snapshot`, declared in the root `[dependency-groups] dev`. Three surfaces are
pinned in one file, because they can drift apart three different ways: the declared
`TOOL_SPECS`, the input schemas the live registry actually serves, and `odi_schema()`
for the entities those tools move.

The pins cover structure — argument names, which of them are required, the read/write
effect, the ODI stage, and the JSON-schema shape of every entity field. They do not
cover wording. A reworded tool summary or field description is not a contract change,
and a gate that fails on one trains people to regenerate without reading.

When the contract is meant to change, regenerate deliberately, read the diff, then
prove the file matches the code:

```bash
uv run pytest tests/contract/test_contract_snapshot.py --inline-snapshot=create
uv run pytest tests/contract -k snapshot
```

CI runs only the second form. The first rewrites a test file, which is the opposite of
a gate, so it never appears in a workflow. `[tool.inline-snapshot] format-command` in
the root `pyproject.toml` pipes the generated literals through `ruff format`, so a
regenerated pin is already in the shape `uv run ruff format --check .` expects.

## Isolation Rules

- Use `InMemoryRepository` in tests. `create_app(InMemoryRepository())` keeps the Studio API off the real `~/.agentic-odi/odi.db`.
- The MCP server builds no store at import. `main()` calls `configure()`; a test calls `configure(InMemoryRepository())` in an autouse fixture and reaches tools through `Client(mcp)` without HTTP.
- Async tests use `@pytest.mark.asyncio` (strict mode).

## Coverage

The authoritative Python gate is the `test` job, not Codecov. Pytest runs with
coverage on, and pytest-cov enforces `[tool.coverage.report] fail_under`
(89) from `pyproject.toml` — token-free, so it gates
a fork PR the same way it gates `main`. On pull requests,
`scripts/coverage_floor.py` refuses a `pyproject.toml` whose `fail_under` is
lower than the base branch's, so the floor can only ratchet upward. The 3.12 job
writes per-distribution percentages to the job summary and uploads
`coverage.xml` to Codecov under the `python` flag; Codecov reports a 90% project
target with a 1% dip (the same 89% minimum) and is not the gate. Patch coverage
is advisory.

Measured on 2026-11-21: **89.52%** combined (16,467 statements, 1,726 missed),
split as:

| Distribution | Coverage |
|---|---|
| `agentic_odi_cli` | 86.44% |
| `agentic_odi_connectors` | 93.70% |
| `agentic_odi_core` | 94.14% |
| `agentic_odi_mcp_server` | 72.36% |
| `agentic_odi_studio_api` | 89.07% |

The Studio is gated by Vitest thresholds instead. `npm run test:coverage`
enforces statements 83, branches 75, functions 83, and lines 83 in
`apps/studio/vite.config.ts`; the values measured on 2026-11-21 are 83.3%,
75.9%, 83.5%, and 83.4%. It writes `apps/studio/coverage/lcov.info`, uploaded
to Codecov under the `studio` flag on a non-blocking basis. The Vitest thresholds
are what gate the merge. `scripts/coverage_map.py --check` keeps the generated
map in `docs/development.md` in sync with the test tree.

### Known coverage gaps

Recorded from issue #88 so the holes the coverage map exposes are not hidden.
None of these are fixed by the coverage work itself; they are the next tests to
write. The numbers are from the 2026-11-21 run.

Python:

- `apps/studio-api/.../studio/changelog.py` measures **30%**. The markdown
  parser is reached only through `/api/changelog` against the real
  `CHANGELOG.md`, and it is the least-covered Python module in the tree.
- `packages/core/src/agentic_odi_core/intent_store.py` measures **75%**. Its
  uncovered lines are concentrated in the remote-sync half of the store.
- `apps/studio-api/.../studio/chat.py` measures **91%**. What remains uncovered
  is the failure and fallback handling: model errors, a mid-stream stop, and the
  catch-all turn handler.
- `agentic_odi_mcp_server` is the lowest distribution at **72.36%**, more than
  twenty points below `agentic_odi_core`.

Studio:

- `src/ui/catalog.ts` (**37.93%** lines, **10.34%** branches) and
  `src/ui/primitives.tsx` (**26.82%** lines) are the least exercised modules.
- `src/state/StudioContext.tsx` measures **76.82%** lines and **62.7%** branches
  even with its own test file; `useMediaQuery` returns `false` under jsdom, so
  the mobile branch never runs.
- `src/ui/cards.tsx` measures **76.97%** lines.

## Frontend

```bash
npm --prefix apps/studio run lint
npm --prefix apps/studio run typecheck
npm --prefix apps/studio test -- --run
npm --prefix apps/studio run test:coverage
npm --prefix apps/studio run build
cd apps/studio/src-tauri && cargo fmt --check && cargo clippy -- -D warnings && cargo check
```

The self-updater lives in `apps/studio/src/updater/` and is covered by vitest:
`machine.test.ts` (state transitions, including the failed-check status line
naming the last *successful* check), `service.test.ts` (scheduling, download,
install, and the bounded in-session action log), `transport.test.ts` (Tauri boundary), and the
`UpdateBanner`/`UpdateSettings` component tests. `LeftDrawer.test.tsx`,
`ShellBar.test.tsx`, and `SettingsPanel.test.tsx` cover the UI integration points.

The outbox drain guard in `apps/studio/src/bff/outbox.ts` is covered by
`outbox.test.ts`, which races two drains twice: once with a `navigator.locks`
stub and once with `navigator.locks` deleted so the lease row runs. Both assert
exactly one send per record, and the lease path also proves a crashed holder's
lease is reclaimed only after it expires and that a running drain renews it.

The IndexedDB schema and its migrations are covered by two files under
`apps/studio/src/bff/store/`. `migrations.test.ts` asserts the registry has a
step for every version up to `DB_VERSION` and that a gap fails with a message
naming the missing version, so raising the version without a migration fails the
suite instead of throwing `ConstraintError` on an existing database.
`indexedDbStore.test.ts` seeds a v1 database with a row in all seven stores,
opens it with the current code, and asserts every row is unchanged and the
migrated schema equals a fresh database's (store names, key paths,
auto-increment flags, and index names). The same file opens a second connection
at a higher version and asserts the first closes and sets `needsReload` instead
of blocking the upgrade.

Copied UI is guarded structurally: `src/vendor/boundary.test.ts` reads every
`.ts` and `.tsx` file under `apps/studio/src/vendor/` and fails on a specifier
that resolves into a product slice (`state`, `api`, `assistant`, `bff`). It is
the second pair of eyes behind the ESLint rule in
`apps/studio/eslint.config.js`, because widening a lint glob silently deletes
the rule. See [Vendor alley](vendor.md).

## Accessibility

Accessibility is tested, not asserted. Four kinds of checks run with the normal
test suites, so a regression turns the build red without a separate command:

- **axe sweep** — `src/test/a11y.test.tsx` renders every shipping surface
  (matrix, job map, catch-up feed, settings, first-run wizard, command palette,
  chat stage, changelog dialog, decision brief) inside a real `<main>` and runs
  [axe-core](https://github.com/dequelabs/axe-core) through `vitest-axe`, with
  zero WCAG 2.1 A/AA violations allowed. The helper lives in `src/test/axe.ts`.
  `vitest-axe@0.1.0` ships an empty `extend-expect` module, so the helper
  asserts on `results.violations` directly instead of the `toHaveNoViolations`
  matcher; the output names the rule, its help text, and the offending
  selector.
  - `color-contrast` is disabled in this sweep: jsdom has no layout, so every
    element computes as transparent-on-white and axe cannot measure real
    colours. Contrast is covered by the next two bullets instead.
- **theme contrast** — `src/styles/theme.test.ts` derives both palettes from
  `theme.css` and asserts every text token (`--text`, `--muted`, `--faint`,
  `--accent`, `--green`, `--amber`) clears 4.5:1 on `--bg` and `--bg-raised`,
  and that the focus ring (`--accent`) clears the 3:1 non-text minimum. The
  same file fails if the stylesheet references a custom property that nothing
  defines, which is how the `--studio-*` aliases silently stopped resolving.
  Measured today: dark text 17.6, muted 8.2, faint 5.1, accent 6.8; light text
  16.6, muted 6.1, faint 4.6, accent 5.0.
- **keyboard and structure** — `src/test/keyboard.test.tsx` asserts the shell
  landmarks, skip link, and `<main>` target, then parses every non-test `.tsx`
  with the TypeScript AST and fails on any intrinsic element that carries
  `onClick` without being a native control or declaring
  `role` + `tabIndex` + `onKeyDown`. Component-level suites cover the rest:
  roving tabindex and arrow keys on the opportunity matrix, `aria-activedescendant`
  in the command palette, focus trapping and focus restore in the mobile lens
  and changelog dialog, and a single polite live region per transcript.

- **artifact structure** — `scripts/artifact_a11y.py` is the one owner of the
  rules an artifact's markup has to satisfy: one `<h1>`, no skipped heading
  level, a named table with scoped headers, a labelled or deliberately hidden
  image, and no id used twice. `tests/scripts/test_artifact_a11y.py` proves each
  rule with a fixture that breaks exactly one of them, `website/tests/test_site.py`
  runs the rule set over every built page, and
  `tests/scripts/test_artifact_inventory.py` scans the artifact roots so a
  renderer nobody registered fails the build by path. The brief is rendered in
  the browser, where Python cannot follow, so `src/components/brief/BriefLens.test.tsx`
  asserts the same four rules against its DOM. Passing these checks is a
  structural statement, not WCAG conformance and not a screen-reader
  certification — that evidence is ALH-252's to collect.

Reduced motion is honoured globally in `theme.css`: `@media
(prefers-reduced-motion: reduce)` collapses the `--motion-*` duration tokens to
`0ms` and turns off `scroll-behavior`, so a new rule inherits it by reading a
token instead of opting in. Motion driven from JavaScript reads
`useReducedMotion()` (`src/lib/useReducedMotion.ts`), which follows a change
without a reload. The budget is asserted in `src/styles/motion.test.ts`: every
duration outside the token block must be a token, exactly one reduced-motion
rule exists, and only the thinking dots and the streaming caret loop.

### Contrast as a build gate

The jsdom sweep above cannot measure contrast, so the browser carries that
half of the gate (issue #543, parent #331). `e2e/a11y.spec.ts` renders the five
core screens — home, the opportunity landscape, the records lens, catch-up, and
settings — in both themes and fails when a screen paints a pair that is not on
the known list, naming the screen, the selector, both colours, and the ratio.
The job is required: `.github/workflows/ci.yml` runs it as `Contrast gate` and
`ci-green` depends on it.

- **the walker** — `src/test/contrast.ts` resolves the effective background by
  walking the ancestors and folding each `background-color` and each gradient
  stop together. axe skips any element over a gradient and returns it as
  `incomplete`, which is exactly the shell, the hero, and the charts, so the
  walker measures them itself and reports a pair it still cannot resolve (an
  image, a filter) as `indeterminate` rather than skipping it. It is
  self-contained: the spec serialises it into the page with
  `Function.prototype.toString`, and `src/test/contrast.test.ts` runs the same
  source in jsdom.
- **the raw-colour gate** — `src/styles/colors.test.ts` fails on a hex or
  `rgb()` literal outside `theme.css`, naming the file and line, so a component
  cannot inline a colour the theme does not own. A handful of files whose
  colours are structural (generated artwork, print media, SVG chart fills) are
  named in `ALLOWED_FILES` with a reason and an issue; the list is capped and
  fails on a stale entry, so it can only shrink.
- **the known pairs** — `e2e/a11y/knownPairs.ts` records the token-level
  failures the walker finds today, each owned by #542 ("fix the tokens that
  fail AA", not yet merged) or #335. It is a ratchet: an unlisted pair fails
  immediately, and an entry that stops failing fails too, so the list can only
  shrink. When #542 lands, the gate reports the stale entries and they are
  deleted.

A deliberately low-contrast pair is injected in the spec's last test, so the
gate is proven to fail rather than assumed to.

## End-to-end

The browser-level suites live in `apps/studio/e2e/` and run with
[Playwright](https://playwright.dev). The sidecar-backed suite drives the real
Studio against the real sidecar and MCP server — no mocked network calls — so
it covers the seams that neither pytest nor vitest can: the SPA's assumptions
about the sidecar's response shapes, the sidecar's hydration of the canvas, and
the first-run wizard's ordering relative to the rest of the app. The
no-sidecar suite uses one 503 stub for `/api/**`, deliberately, so the fallback
path is deterministic rather than dependent on a static server's SPA answer.

```bash
npm --prefix apps/studio run build            # the sidecar serves apps/studio/dist
npm --prefix apps/studio run test:e2e         # the product suite, chromium + mcp-backend
npm --prefix apps/studio run test:e2e:smoke   # the blocking @smoke subset
npm --prefix apps/studio run test:e2e:visual  # the opt-in screenshot contract
```

Playwright's `webServer` array starts the MCP server, the Studio sidecar, and
a second sidecar on the MCP passthrough backend. `chromium` (the local
backend, the product default) and `mcp-backend` (the passthrough) make up
`test:e2e`. `visual` and `screenshots` are opt-in and run by name.

**A spec is collected by exactly one project.** `chromium` ignores
`mcp-backend.spec.ts`, `visual.spec.ts` and `pr-screenshots.spec.ts`. Before
#1118 it did not ignore the visual spec, so twelve comparisons ran twice, under
two snapshot names, and one contract produced two independent verdicts.

`playwright.no-sidecar.config.ts` is the second, required configuration. It
serves the built SPA from `vite preview` with no sidecar or MCP process; each
test answers `/api/**` with a 503 HTML page, a 502 (the hosted Worker's
`sidecar_unavailable` shape), or a socket error, so all three transport
failures take the browser path. It proves the four things the product promises
without one: the stage loads, the assistant answers, a capture lands in
IndexedDB, and a reload still shows it. Run it with
`npm --prefix apps/studio run test:e2e:no-sidecar`. Its spec sits beside
`e2e/no-sidecar/offline.spec.ts`, which is a different suite (#545) that does
need the sidecar, so `chromium` ignores only the one file.

Locators bind to what a user perceives — a role, a label, or visible text —
never to a `data-testid`, of which the application has none, and never to a CSS
class. A class-based locator reports "not visible" when a class moves, which
names the symptom rather than the promise the test was making; a locator that
asserts an attribute one shell happens to set (`aria-label` on the docked lens,
which is labelled by `aria-labelledby`) passes at one viewport and fails at the
other. A docked lens is therefore matched through the shell's own close control
(`openLens`), never by its title: the title is copy, and the capture and
landscape lenses have already been renamed once (#1350). The two structural
handles left are the pre-JavaScript `#boot` shell,
which has no roles because it paints before any script runs, and the
`[role=…]` selector that finds banner rows before `banners()` narrows them to
the one with actions in it — Radix renders each toast twice, as the row a
person sees and as a hidden announcer with the same role and text.

`first-paint.spec.ts` is the exception to "drives the real sidecar": it aborts
the module bundle so it can read the pre-JavaScript shell in `index.html`, then
compares the colour it painted against the `--bg` token for each theme.

### Isolation: one reset, before every test

`e2e/fixtures.ts` exports the `test` and `expect` every spec imports. Its
automatic fixture calls `resetStudioState()` before each test: it deletes every
job (a job takes its steps, outcomes and evidence with it), clears conversation
memory, and dismisses unread signals. The sidecar, its SQLite stores and the
MCP server are shared by the whole run — that is the point of the suite — so
anything a spec leaves behind is state the next spec inherits, and the app
restores the most recent conversation on boot.

The reset used to be hand-rolled per spec, jobs only, with conversation memory
cleared by exactly one file. That made the result depend on the order Playwright
happened to choose, and `/brief` inside a neighbour's thread is what a `brief`
failure looked like (#1118).

A studio that has just been emptied is a studio that has not met the product

yet: it opens the connector offer over the composer, and a modal hides the
composer behind it. `waitForStudioReady()` answers that offer the way a person
would, so a spec that starts from the shared reset reaches the composer without
its own onboarding code. It belongs in the readiness helper for the same reason
the reset belongs in a fixture: a spec that has to remember it is a spec that
will eventually forget (#1118).

### The visual regression harness

`e2e/visual.spec.ts` is a screenshot contract that renders six screens — Records,
Landscape, Capture, Job map, Segments, and Evidence — at two viewports (desktop
1280×800 and mobile 390×844) and in both themes (dark and light). It also records
mobile Landscape and Segments at 390px, and the Landscape with a long job name.

```
6 screens × 2 viewports × 2 themes = 24 baseline tests
+ 2 overflow screens × 2 themes = 4 mobile overflow tests
+ 1 long-name screen × 2 themes = 2 long-name tests
= 30 committed baselines
```

The overflow and long-name captures record the layout; they do not assert that
nothing is clipped. A clipped screen is recorded as the baseline, so a change in
clipping only fails once someone re-captures the image.

The project is called `visual` and runs with `npm run test:e2e:visual`
(`playwright test --project=visual`). It is a **required** CI job (`.github/workflows/ci.yml`
job `visual`) and blocks merges when rendering changes.

**Baselines** live under `e2e/visual.spec.ts-snapshots/` and are
committed to the repository. They are rendered on Linux (the CI runner) with
`animations: "disabled"`, `caret: "hide"`, and `scale: "css"` from
`playwright.config.ts`. A baseline change must be reviewed by eye before the
PR is approved.

**Mobile navigation:** at ≤1023px the left drawer is a Sheet opened via the
"Show navigation" button in the ShellBar. `helpers.openView` handles this
automatically.

**Seeding:** every test seeds its canvas through the API before the page opens
(`e2e/visual/fixtures.ts`). `seedCanvas` creates a job, its outcomes, steps,
and evidence in that order (outcomes before steps, because steps require
`allow_empty_job_map=false` by default). Segments and Evidence tests call
`seedSegments` which triggers segmentation via `POST /api/segment_market`
(test-only endpoint in `apps/studio-api/src/agentic_odi_studio_api/studio/router.py`).

**Updating baselines:** run `npm run test:e2e:visual -- --update-snapshots` on a
Linux machine (or in CI via a workflow dispatch), commit the new images, and
have a reviewer confirm the diffs are intentional.

### The required lanes block a merge; the full suite is signal

CI runs three browser jobs:

- **`e2e-smoke` is required.** It runs the `@smoke`-tagged handful — the settled
  shell, the first run, canvas hydration, one conversation turn, and one boot on
  the MCP backend — with `--retries=0`, so a race fails instead of retiring
  quietly. It has no `continue-on-error` and no repository-variable kill switch:
  turning it off is a code change and a reviewed one.
- **`e2e` is advisory.** It runs the whole suite with `--retries=1` and
  publishes every failure (assertion, locator, call site, attempt count), the
  tests that passed only on retry, and the traces under `test-results/`. Set the
  repository variable `AGENTIC_ODI_E2E` to `false` to skip it, or
  `AGENTIC_ODI_E2E_BLOCKING` to `true` to make it block. It is too broad and too
  slow to be a merge gate on its own, which is why the narrow lane exists.
- **`e2e-no-sidecar` is required.** It runs the product's most common first
  run — a built SPA, no sidecar process, every `/api/**` request answered 503
  (and, in one scenario, 502 or a socket error) — under its own configuration,
  and proves the load, answer, capture and reload promises. It has no
  `continue-on-error` and no kill switch either: a refactor that deletes the
  browser fallback turns CI red.

A retry is recorded, never concealed: `retries: 1` keeps the first attempt's
trace, and the summary names every test that needed the second one.

### A flaky spec is fixed or parked, never retried indefinitely

`e2e/quarantine.ts` is the only way to park one. The spec carries
`// quarantined: #<issue> <YYYY-MM-DD>` in its first twenty lines, and the
ledger carries the issue, the date, and a reason. `src/test/e2eQuarantine.test.ts`
fails when a marker has no entry, an entry has no marker, the two disagree, or
the entry is more than thirty days old. A parked spec still runs, so a fix is
proven by deleting the entry. The list is empty today.

## Observability

Two record shapes are asserted, and both are asserted on their contents rather
than on a line existing:

- `apps/studio-api/tests/test_studio_observability.py` checks the per-turn JSON
  line carries the token counts and the model, that a backend without usage
  leaves the counts `null` (never estimated), and that no API key, bearer token,
  or authorization header reaches a record.
- `apps/studio-api/tests/test_studio_chat_stream.py` drives a usage chunk and a
  backend that rejects `include_usage`, so the fallback path is exercised.
- `apps/mcp-server/tests/test_tool_timing.py` captures one log record per tool
  call and asserts the tool name, the duration key, and — for a failing tool —
  the envelope code the client already branches on.
- `packages/core/tests/test_logging.py` checks the shared `configure_logging()`
  is idempotent: calling it twice does not duplicate a handler.

See [Observability](observability.md) for the two record shapes.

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
