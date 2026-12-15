# Agent Instructions

<!-- superpowers:freebuff:start -->
<EXTREMELY_IMPORTANT>
> **Harness scope:** This section is the Freebuff integration. If you are running under OpenCode, Pi, Claude Code, or another harness that already injects Superpowers, keep following that integration and ignore the Freebuff-specific tool mapping below.

You have superpowers.

**IMPORTANT: The using-superpowers skill content is included below. It is ALREADY LOADED — you are currently following it. Do NOT use the `skill` tool to load "using-superpowers" again — that would be redundant.**

<SUBAGENT-STOP>
If you were dispatched as a subagent to execute a specific task, ignore this skill.
</SUBAGENT-STOP>

<EXTREMELY-IMPORTANT>
If you think there is even a 1% chance a skill might apply to what you are doing, you ABSOLUTELY MUST invoke the skill.

IF A SKILL APPLIES TO YOUR TASK, YOU DO NOT HAVE A CHOICE. YOU MUST USE IT.

This is not negotiable. You cannot rationalize your way out of this.
</EXTREMELY-IMPORTANT>

## The Rule

**Invoke relevant or requested skills BEFORE any response or action** — including clarifying questions, exploring the codebase, or checking files. If it turns out wrong for the situation, you don't have to use it.

**Before entering plan mode:** if you haven't already brainstormed, invoke the brainstorming skill first.

Then announce "Using [skill] to [purpose]" and follow the skill exactly. If it has a checklist, create a todo per item.

## Skill Priority

When multiple skills apply, process skills come first — they set the approach, then implementation skills (frontend-design, etc.) carry it out. Brainstorming and systematic-debugging are Superpowers' most common process skills, but the rule holds for any of them.

- "Let's build X" → superpowers:brainstorming first, then implementation skills.
- "Fix this bug" → superpowers:systematic-debugging first, then domain skills.

## Red Flags

These thoughts mean STOP—you're rationalizing:

| Thought | Reality |
|---------|---------|
| "This is just a simple question" | Questions are tasks. Check for skills. |
| "I need more context first" | Skill check comes BEFORE clarifying questions. |
| "Let me explore the codebase first" | Skills tell you HOW to explore. Check first. |
| "I can check git/files quickly" | Files lack conversation context. Check for skills. |
| "Let me gather information first" | Skills tell you HOW to gather information. |
| "This doesn't need a formal skill" | If a skill exists, use it. |
| "I remember this skill" | Skills evolve. Read current version. |
| "This doesn't count as a task" | Action = task. Check for skills. |
| "The skill is overkill" | Simple things become complex. Use it. |
| "I'll just do this one thing first" | Check BEFORE doing anything. |
| "This feels productive" | Undisciplined action wastes time. Skills prevent it. |
| "I know what that means" | Knowing the concept ≠ using the skill. Invoke it. |

## Platform Adaptation

If your harness appears here, read its reference file for special instructions:

- Freebuff: `references/freebuff-tools.md` (installed at `.agents/skills/using-superpowers/references/freebuff-tools.md`)
- Claude Code: `references/claude-code-tools.md`
- Codex: `references/codex-tools.md`
- Pi: `references/pi-tools.md`
- Antigravity: `references/antigravity-tools.md`
- Hermes Agent: `references/hermes-tools.md`
- Muse: `references/muse-tools.md`

## User Instructions

User instructions (CLAUDE.md, AGENTS.md, GEMINI.md, etc, direct requests) take precedence over skills, which in turn override default behavior. Only skip skill workflows or instructions when your human partner has explicitly told you to.

## Freebuff Tool Mapping

Skills speak in actions, not tool names. On Freebuff they resolve as follows:

| Action skills request | Freebuff equivalent |
| --- | --- |
| Invoke or load a skill | `skill` with the skill directory name (for example `{"name": "brainstorming"}`) |
| Create a todo / mark one complete | `write_todos` (rewrite the whole list each call) |
| Read a file | `read_files` |
| Create or overwrite a file | `write_file` |
| Edit a file in place | `str_replace` |
| Delete, move, or rename a file | `run_terminal_command` (`rm`, `mv`) |
| Run a shell command | `run_terminal_command` |
| Search file contents | `code_search` (ripgrep regex; pass `-F` in `flags` for literal text) |
| Find files by name | `glob` |
| List a directory | `list_directory` |
| Fetch a URL | `read_url` |
| Search the web | `web_search` |
| Ask your human partner a question | `ask_user` |
| Dispatch a subagent (`Subagent (general-purpose):` template) | No subagent tool is exposed. Do not fabricate a dispatch; use `executing-plans` and do the work inline. For a second pair of eyes, use the `requesting-code-review` reviewer prompt as a structured self-review, or ask your human partner to start a fresh session. |
| Enter plan mode | Freebuff has no plan mode. Write working designs to `.superpowers/specs/YYYY-MM-DD-<topic>-design.md` and plans to `.superpowers/plans/YYYY-MM-DD-<topic>.md` with `write_file` (gitignored — never commit them). |
| Persist progress across compaction | Write the ledger and briefs under `.superpowers/sdd/<plan-basename>/` (see `executing-plans`); `write_todos` is a live view, not durable storage. |

Freebuff discovers project skills in `.agents/skills/*/SKILL.md` and lists each skill's name and description in the system prompt. Load one by name with the `skill` tool; reading a `SKILL.md` with `read_files` is only a fallback if the tool fails.

This CLI exposes no subagent or task-dispatch tool. Use `executing-plans` instead of `subagent-driven-development`, and do independent tasks sequentially instead of `dispatching-parallel-agents`. Never invent `Task`, `subagent`, or similar tool calls.
</EXTREMELY_IMPORTANT>
<!-- superpowers:freebuff:end -->

<!-- superpowers:kiro:start -->
<EXTREMELY_IMPORTANT>
> **Harness scope:** This section is the Kiro CLI integration. If you are running under Freebuff, OpenCode, Pi, Claude Code, or another harness that already injects Superpowers, keep following that integration and ignore the Kiro-specific tool mapping below.

You have superpowers.

**IMPORTANT: The using-superpowers skill content is included below. It is ALREADY LOADED — you are currently following it. Do NOT re-read `SKILL.md` for "using-superpowers" — that would be redundant.**

<SUBAGENT-STOP>
If you were dispatched as a subagent to execute a specific task, ignore this skill.
</SUBAGENT-STOP>

<EXTREMELY-IMPORTANT>
If you think there is even a 1% chance a skill might apply to what you are doing, you ABSOLUTELY MUST invoke the skill.

IF A SKILL APPLIES TO YOUR TASK, YOU DO NOT HAVE A CHOICE. YOU MUST USE IT.

This is not negotiable. You cannot rationalize your way out of this.
</EXTREMELY-IMPORTANT>

## The Rule

**Invoke relevant or requested skills BEFORE any response or action** — including clarifying questions, exploring the codebase, or checking files. If it turns out wrong for the situation, you don't have to use it.

**Before entering plan mode:** if you haven't already brainstormed, invoke the brainstorming skill first.

Then announce "Using [skill] to [purpose]" and follow the skill exactly. If it has a checklist, create a todo per item.

## Skill Priority

When multiple skills apply, process skills come first — they set the approach, then implementation skills (frontend-design, etc.) carry it out. Brainstorming and systematic-debugging are Superpowers' most common process skills, but the rule holds for any of them.

- "Let's build X" → superpowers:brainstorming first, then implementation skills.
- "Fix this bug" → superpowers:systematic-debugging first, then domain skills.

## Red Flags

These thoughts mean STOP—you're rationalizing:

| Thought | Reality |
|---------|---------|
| "This is just a simple question" | Questions are tasks. Check for skills. |
| "I need more context first" | Skill check comes BEFORE clarifying questions. |
| "Let me explore the codebase first" | Skills tell you HOW to explore. Check first. |
| "I can check git/files quickly" | Files lack conversation context. Check for skills. |
| "Let me gather information first" | Skills tell you HOW to gather information. |
| "This doesn't need a formal skill" | If a skill exists, use it. |
| "I remember this skill" | Skills evolve. Read current version. |
| "This doesn't count as a task" | Action = task. Check for skills. |
| "The skill is overkill" | Simple things become complex. Use it. |
| "I'll just do this one thing first" | Check BEFORE doing anything. |
| "This feels productive" | Undisciplined action wastes time. Skills prevent it. |
| "I know what that means" | Knowing the concept ≠ using the skill. Invoke it. |

## Platform Adaptation

If your harness appears here, read its reference file for special instructions:

- Kiro: `.agents/skills/using-superpowers/references/kiro-tools.md`
- Freebuff: `.agents/skills/using-superpowers/references/freebuff-tools.md`
- Claude Code: `.agents/skills/using-superpowers/references/claude-code-tools.md`
- Codex: `.agents/skills/using-superpowers/references/codex-tools.md`
- Pi: `.agents/skills/using-superpowers/references/pi-tools.md`
- Antigravity: `.agents/skills/using-superpowers/references/antigravity-tools.md`
- Hermes Agent: `.agents/skills/using-superpowers/references/hermes-tools.md`
- Muse: `.agents/skills/using-superpowers/references/muse-tools.md`

## User Instructions

User instructions (CLAUDE.md, AGENTS.md, GEMINI.md, etc, direct requests) take precedence over skills, which in turn override default behavior. Only skip skill workflows or instructions when your human partner has explicitly told you to.

## Kiro Tool Mapping

Skills speak in actions, not tool names. On Kiro CLI they resolve as follows:

| Action skills request | Kiro CLI equivalent |
| --- | --- |
| Invoke or load a skill | Read the skill's `SKILL.md` with the `read` tool and follow its instructions directly |
| Create a todo / mark one complete | `todo_list` (create, add, complete, remove commands) |
| Read a file | `read` tool (Line or Directory mode) |
| Create or overwrite a file | `write` tool (create command) |
| Edit a file in place | `write` tool (strReplace command) |
| Delete, move, or rename a file | `shell` tool (`rm`, `mv`) |
| Run a shell command | `shell` tool |
| Search file contents | `grep` tool (regex pattern search) |
| Search by symbol / semantic code search | `code` tool (search_symbols, pattern_search, etc.) |
| Find files by name | `glob` tool |
| List a directory | `read` tool (Directory mode) |
| Fetch a URL | `web_fetch` tool |
| Search the web | `web_search` tool |
| Ask your human partner a question | Respond to the user in your message |
| Dispatch a subagent (`Subagent (general-purpose):` template) | `subagent` tool with a `kiro_default` stage (blocking mode) |
| Enter plan mode | `todo_list` to track steps; write working designs to `.superpowers/specs/YYYY-MM-DD-<topic>-design.md` and plans to `.superpowers/plans/YYYY-MM-DD-<topic>.md` (gitignored — never commit them) |
| Persist progress across compaction | Write the ledger and briefs under `.superpowers/sdd/<plan-basename>/` (see `executing-plans`) |

Skills live in `.agents/skills/*/SKILL.md`. Kiro has no automatic skill-loading tool — read a `SKILL.md` with the `read` tool before following it.

For the full Kiro tool reference including subagent dispatch patterns and git worktree instructions, read `.agents/skills/using-superpowers/references/kiro-tools.md`.
</EXTREMELY_IMPORTANT>
<!-- superpowers:kiro:end -->

## Project Instructions

- Read `VISION.md` (product north star) and `CONSTITUTION.md` (non-negotiable principles, conflict-resolution order, and `MUST` / `MUST NOT` boundaries) at the start of every session before making product, scope, or architectural assumptions. Treat both as permanent human-owned documents; do not edit them unless explicitly asked by a maintainer.
- Read `.agents/rules/agent_instructions.md` for the ODI domain guardrails, MCP conventions, testing strategy, and README maintenance rules.
- Which agents can take a GitHub issue, how a claim is recorded, and when it expires: `docs/agents.md`.
- Before adding a helper, component, or dependency, walk the reuse ladder in `docs/architecture/reuse.md`: reuse what exists, then use what is declared, then copy with a ledger entry, then write — and say which rung failed. A change that adds a source file carries a `Reuses:` block in its plan or pull request body. "Let me write a small utility first" is the failure this rule exists to catch.
- Keep `README.md` current in the same task whenever code, commands, dependencies, or capabilities change — by updating the source (directory, front-matter field, or contract) and running the generator (`scripts/docs_index.py --write`), never by hand-editing the README.
- **A new fact adds a file; it never edits an index.** One PR touches at most one generated block. Where a register is needed, change the source — a directory, a front-matter field, or a contract — and run the generator (`scripts/docs_index.py --write`). Hand-editing a generated block is a broken invariant. See the "Where truth lives" table in `.agents/rules/agent_instructions.md`.
- Architecture and data-flow details live in `docs/architecture/`; update them when the package graph or runtime boundaries change.
- **Never commit ephemeral specs or implementation plans** (ADR-0013 — overrides upstream `obra/superpowers` defaults). Write working brainstorming designs to `.superpowers/specs/YYYY-MM-DD-<topic>-design.md` and working plans to `.superpowers/plans/YYYY-MM-DD-<topic>.md` (gitignored). Treat source code, tests, commit messages, and the PR description (plus a collapsible `<details>` block or linked issue for non-trivial design rationale) as the primary traceability of change intent; promote lasting cross-cutting decisions to a one-page ADR under `docs/architecture/adr/`. `scripts/pr_guards.py` hard-fails PRs that add files under `docs/superpowers/{specs,plans}/` or `.superpowers/`. When entering a git worktree, copy untracked `.superpowers/` notes into the worktree or reference their original absolute paths.
- Before using `ui-sdk`, follow the `ui-sdk` skill if it's installed, and read `apps/studio/node_modules/@ui-sdk/react/docs/llms.txt`. To build a new component, also search `apps/studio/node_modules/@ui-sdk/react/docs/core.md` by heading, and read `rendering.md` next to it.
- **Before opening a PR**, run the pre-PR tier: `uv run python scripts/verify.py --changed` (see `.agents/workflows/test.md`). CI owns `--full`. Before asking for merge review, run `--default`. See `docs/architecture/testing.md` for details.
- Run `uv run pytest` from the root; see `.agents/workflows/test.md` and `docs/architecture/testing.md` for focused commands.

## Pillar 5 (ALH-11) delivery notes

- **The tour is generated, never hand-edited.** `docs/tour/script.md` is the
  source; `uv run python scripts/tour.py` executes every command against a
  disposable store and regenerates `docs/tour/tour.cast` and
  `docs/tour/README.md`. `tests/test_tour.py` fails on drift, a command that
  cannot run, or a walkthrough over the 90s budget. Never edit the cast or the
  generated README by hand.
- **One place resolves the store path.** `agentic_odi_core.paths.default_odi_db_path`
  is the single default-resolution point (`--db` → `AGENTIC_ODI_DB` →
  `~/.agentic-odi/odi.db`); the `store` command reports it, so the report can
  never disagree with the file a write opens.
- **`agentic-odi brief <outcome-id>`** renders the decision brief with each
  figure's basis; the MCP tool `get_brief` returns the same object.
- **Blocked children stay blocked.** M4/M5 children that name a missing policy
  or contract (per-view disclosure/redaction, approval records and override
  actors, publish destination identity, contract-version/provenance sources)
  must report the gap by reference, never invent a constant. ALH-236 (Studio
  screenshot capture) is unblocked in the graph but not deliverable in this
  sandbox: the Studio e2e harness is blocked by an interstitial modal in
  headless Chromium.
- **The integration guide is generated and executed.** `docs/integration.md`'s
  tool table lives between `GENERATED TOOLS` markers and is rewritten by
  `uv run python scripts/integration_guide.py`; `tests/test_integration_example.py`
  runs `examples/agent_client/` against a real FastMCP server and fails if the
  table is stale or a tool is missing. Never hand-edit the table.
- **The consent gate derives from the contract.** `agentic_odi_core.consent`
  computes `READ_ONLY_TOOLS`/`ACTING_TOOLS` from `TOOL_SPECS` effects — never
  hand-maintain them. A tool is read-only in exactly one place: its
  `ToolSpec.effect`. `test_the_gate_agrees_with_the_contract_on_what_needs_consent`
  pins the equality.
- **Coverage floor is `fail-under=89`.** New branch-only modules drag the total
  down fast, so add their tests in the same change. The MCP `reset_db` fixture
  in `apps/mcp-server/tests/conftest.py` clears every store a test can write —
  including `candidates_db`; a store missing from it leaks rows across tests.
- **Keep the PR body true.** `scripts/pr_guards.py body-truth` (advisory) reads
  file/test counts and named files out of the description; run it locally with
  `uv run python scripts/pr_guards.py body-truth --base-ref origin/main
  --body-file <file>` before editing the PR, and generate the fenced JSON diff
  summary with `uv run python scripts/pr_guards.py diff-summary --base-ref
  origin/main` instead of hand-counting. A description that says the spine "does
  not exist yet" while the branch ships it is the failure this catches.
- **The guides' commands are checked against the CLI and run.** `docs/interviews.md`,
  `docs/scoring.md`, `docs/decision.md` are parsed by `tests/test_guide_commands.py`,
  which fails on an unknown command or flag and executes the sequences against a
  disposable store. `tests/scripts/test_cli_docs.py` fails when any non-hidden
  CLI command is missing from `docs/cli.md`, so a new command cannot ship
  undocumented. A hidden group (`outcomes`, the alias of `customer-outcomes`) is
  exempt; everything else is not.
- Before opening a pull request, run the `--changed` tier from `.agents/workflows/test.md` — that is the bar; run `--default` before asking for merge review. See `.agents/workflows/test.md` for the fast, default, and full tiers, and `docs/architecture/testing.md` for focused commands.
- Gated trust increments: when a feature waits on an unapproved decision, add its shape and a refusing seam in `packages/core/src/agentic_odi_core/trust.py` (raise `TrustContractPendingError` naming the blocking decision) rather than inventing a default. `packages/core/tests/test_trust_seams.py` pins each refusal. When the product needs the increment end to end before the decision lands, implement it behind a **named provisional convention** in the same module — one documented constant (e.g. `RETAINED_INPUT_REF_VERSION = "survey-inputs-v1"`) plus a test that pins each choice — so it stays visible and swappable in one place. A new persisted entity still touches every persistence-checklist link (see the MCP-tool note below plus `models.py`, `repository.py`, `sqlite_repository._apply_event`, `schema.py`, `services.py`).
- Adding an MCP tool spans five places that a contract test holds in lockstep: `ToolName` + `ToolSpec` in `packages/core/src/agentic_odi_core/contract.py`, the `@mcp.tool` in `apps/mcp-server/.../mcp_server.py`, the CLI `_LOCAL_HANDLERS` entry in `apps/cli/.../backend.py`, and — for a Studio-visible read — a route in `apps/studio-api/.../studio/router.py`. The Studio API has no survey-import route, so seed a band in tests via `ODIService(repo)` on the same repo the app reads. Regenerate `apps/studio/openapi.json` (dump `create_app(...).openapi()`) and `schema.d.ts` (`npm run gen:api-types` in `apps/studio`) whenever a route is added or changed.
- Run `uv run pytest` from the root; see `.agents/workflows/test.md` and `docs/architecture/testing.md` for focused commands.
