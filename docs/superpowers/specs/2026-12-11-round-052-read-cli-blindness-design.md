# Round 52 — `extract.read_cli` is blind to most of the CLI; its anti-drift tests test the extractor against itself

## The flaw

`website/tools/extract.py:363-406` `read_cli(cli_py)` is supposed to return
"the CLI command tree: top-level commands and their sub-commands" by
AST-walking `cli.py`. It has two structural defects:

1. **Typer groups never become commands.** The `add_typer` branch records
   `subapps[name] = []` keyed by CLI name (`"jobs"`, `"connectors"`, …)
   but never appends a top-level command entry. Only `@app.command(...)`
   registrations become commands — so every `add_typer` group vanishes
   from the result unless a same-named top-level command also exists.
2. **Subcommand lookup keys by variable name against CLI names.** The
   second pass takes `parent = call.func.value.id` (the *variable*, e.g.
   `jobs_app`), but `subapps` is keyed by the *CLI name* (`"jobs"`, from
   `add_typer(jobs_app, name="jobs")`). `parent not in subapps` is
   therefore always true, and every group's `subcommands` is `[]`
   unconditionally. (Subcommands defined in sibling modules were never
   reachable by this single-file walk anyway.)

Verified first-hand on `origin/main` (40aa5cdd9) against the live Typer
tree (`typer.main.get_command(app)`): the real CLI has **42** top-level
commands and 23 groups with subcommands (~85 subcommands);
`read_cli(cli.py)` returns **18** names, **missing 25** (`alternatives,
candidates, capabilities, connectors, coverage, customer-outcomes, data,
demo, desired-outcomes, evidence, interviews, jobs, links, outcomes,
profile, schedule, segments, settings, signals, solutions, steps,
strategy, studies, survey, top`), **invents a phantom** `tools` (an AST
`@x.command(name="tools")` call that is not a registered top-level
command), and reports **every** group's subcommands as empty.

The consumers are the anti-drift guards themselves:
`website/tests/test_generated.py:107-115` ("mentions every registered
command") and `test_content_sync.py:82-88` both compare docs against
`read_cli` output — i.e. they test the extractor against itself. They
pass vacuously for more than half the CLI surface: deleting a whole
command group, or renaming a subcommand, cannot fail them. (The shipped
site content is guarded separately — `docs/cli.md` itself is pinned by
`tests/scripts/test_cli_docs.py` — so the blast radius is false
confidence in these two guards, not wrong published content.)

Screened: no round 1–51 branch touched `website/tools/extract.py`
(round 42 touched `docs_index.py` slug collection, a different extractor).

## Root cause

An AST walk of one registration file was asked to reconstruct a command
tree whose authoritative shape lives in the *runtime* Typer objects
assembled across ~20 modules. The walk encodes two wrong assumptions —
that `add_typer` groups will also appear as `@app.command`s, and that
decorator parent variables share names with CLI group names — and since
both consumers compare docs against the extractor's own output, there is
no external oracle to ever catch the divergence. The repo already has
the correct oracle in `scripts/doc_check.py:154-168`
(`cli_command_tree()` introspects `get_command(app)`), used for the
docs-commands check; `read_cli` never adopted it.

## Why it matters

In a repo whose rule is "generated, never hand-edited" (AGENTS.md), the
generated-surface guards are the enforcement mechanism. A guard that
sees 18 of 42 commands and invents a 19th provides false confidence:
entire command groups can drift out of the website content, be renamed,
or be deleted without the named anti-drift test noticing. Test
integrity is the product here — the extractor *is* the test oracle.

## Decision

Introspect the live Typer tree — the same oracle `doc_check` uses —
instead of AST-walking registrations:

1. **`read_cli` builds its result from `get_command(app)`**: top-level
   commands from the root group's `commands`, each entry's
   `subcommands` from that command's own `commands` mapping (one level,
   matching the current output shape: `{"name", "help", "subcommands":
   [{"name", "help"}]}` sorted by name). Help text comes from the live
   click command objects.
2. **The `cli_py` argument is retained for call-site compatibility**
   (both consumers pass the real `cli.py` path) but the tree now comes
   from the registered application itself, so output cannot drift from
   what users can actually invoke — eliminating the phantom-command and
   missing-group classes entirely rather than patching name mapping.
3. **Pin extractor↔live-tree equality in tests**: a test in
   `test_generated.py` asserts `read_cli`'s top-level names and every
   group's subcommand names exactly equal the live Typer tree's. The
   extractor can never again silently diverge from the oracle it is
   supposed to mirror.

The AST helpers (`_kwarg`, parameter extraction for other `extract`
functions) are untouched; only `read_cli`'s tree construction changes.

## Non-goals

- No change to `docs/cli.md` content or to `test_cli_docs.py` (which
  guards the shipped reference separately and correctly).
- No recursive multi-level subcommand expansion beyond the current
  two-level shape (Typer groups here nest one level; deeper levels, if
  ever added, would extend both live walk and consumers together).
- No change to other `extract.py` functions (docs/brief extraction).

## Reuse

- `scripts/doc_check.py:154-168` `cli_command_tree()` introspection
  pattern (`get_command(app)` + recursive `commands` walk) — the
  established in-repo oracle for exactly this tree.
- The existing `read_cli` output shape (`name`/`help`/`subcommands`,
  sorted) so both consumer tests keep their assertions verbatim,
  now against a truthful oracle.
- No new dependency (typer/click already runtime deps of the CLI);
  provenance: in-repo precedent adopted.
