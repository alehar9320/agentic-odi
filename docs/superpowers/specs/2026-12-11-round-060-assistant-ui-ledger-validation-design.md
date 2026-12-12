# Round 60 — assistant-UI ledger: render/build paths skip validation; raw `|`/newline interpolation forges published rows

## The flaw

`scripts/assistant_ui_ledger.py` is the repo's honesty gate for
assistant-ui capability claims: every row must cite a merged PR, a real
file, a known group/status (`validate_entries`, lines 301–346), and the
website renders its tables into the published ledger page.

Two defects, both verified first-hand on `origin/main` (40aa5cdd9):

1. **Validation is opt-in — and the publishing path opts out.**
   `main()` calls `validate_entries` only under `--check` (lines
   373–382); `--score`/`--render`/`--projection` check only
   `load_errors` (parse failures) and render whatever loaded. The
   website build does the same (`build_site.py:294-303`): raises only on
   `load_errors`, then renders ledger + Living Studio projection into
   the published site. An entry whose group/status is unknown, whose
   Adopted row cites no merged PR, duplicates another capability, or
   names a nonexistent file sails into the rendered page as long as its
   JSON parses.
2. **Cells are interpolated raw.** `capability`, `status`, `file`,
   `delivered`, and `notes` are f-stringed into Markdown table rows
   (lines 235–239, 255–258) with no escaping of `|` or newlines.
   Reproduced: an Adopted entry (valid citation `#9`, existing file —
   passes `validate_entries` with `[]`) whose notes contain
   `x | Forged | x | #9 | y` followed by a newline + `## Injected heading`
   renders an extra forged table row and a real injected heading into
   the published HTML (downstream HTML escaping covers `<script>`, not
   Markdown structure forgery). Counts also diverge: an unknown-group
   row is counted in `Total` but dropped from every rendered table
   (`GhostCap in rendered: False` while Total includes it), and a
   typo-status row renders visibly but is excluded from `Total` — the
   page claims "Every row is accounted for" while rows and counts
   disagree in both directions.

Screened: no round 1–59 branch touched `assistant_ui_ledger.py`
(round 42 touched `docs_index.py` slug collection, a different script;
round 52 `extract.py` is the website CLI reader, not this ledger).

## Root cause

Validation was positioned as a separate `--check` mode rather than a
precondition of rendering, and the renderers were written as plain
f-string table builders assuming well-formed single-line cell text.
Each layer trusted the previous one: `main` trusted that whoever runs
`--render` also ran `--check`; `build_site` trusted `load_errors` to
mean "valid"; the renderers trusted cell contents to be table-safe.
The ledger's entire purpose (an honesty gate whose output is published)
is defeated when publishing doesn't pass through the gate.

## Why it matters

The ledger page is the public record of which assistant-ui capabilities
the product actually adopted, with merged-PR citations as evidence.
Bypassing validation on the publish path lets any ledger JSON author
fabricate Adopted rows, forge table structure, and make the page's own
counts lie — silently, in CI and on the deployed site, while `--check`
stays green for anyone who runs it separately.

## Decision

Validate on every path that renders, and escape every cell:

1. **Unified validation gate in `main()`**: load errors *and*
   `validate_entries` (plus `planned_entries_cite_installed_primitives`,
   as `--check` already runs) are computed for **all** modes before any
   output; any issue prints to stderr and returns 1. `--check` becomes
   "validate only" rather than the only validating mode — its output
   and exit codes are unchanged.
2. **Build-site gate**: `build_site.py`'s ledger branch additionally
   runs `validate_entries` and raises `ValueError` (existing style)
   listing issues before rendering ledger/projection markdown, so the
   published site can never render an invalid ledger even if a future
   caller bypasses the CLI.
3. **Cell escaping in both renderers**: a `_cell()` helper replaces
   `|` with `\|` and collapses CR/LF to spaces, applied to capability,
   status, file (inside its backticks), delivered, and notes in
   `render_ledger_markdown` and `render_projection_markdown`
   (via `_format_file_cell`/`_format_delivered_cell` and direct fields).
   Legitimate single-line cells are byte-identical.

With validation gating every render path, unknown-group/status rows can
no longer reach the renderers in production flows, so rendered rows and
`Total` counts agree by construction; the renderers stay pure functions
of already-validated entries.

## Non-goals

- No change to `validate_entries` rules, tallies semantics for valid
  entries, group/status taxonomies, or ledger JSON format.
- No change to `_sorted_entries` ordering or the count/prose templates
  for valid ledgers (rendered output for the shipped ledger is
  byte-identical).
- No sanitization of stored JSON fields at parse time beyond render
  escaping (parse stays lossless; display is made safe).

## Reuse

- `validate_entries` + `planned_entries_cite_installed_primitives` as
  the existing gate (lines 301–358), promoted from `--check`-only to
  every mode — same issues, same messages.
- `build_site.py`'s existing `load_errors` raise shape for the
  validation raise beside it.
- Markdown table cell escaping convention (`\|`, newline folding)
  matching how the generated tables are consumed downstream.
- Existing ledger tests as regression base; the shipped ledger must
  still validate clean (verified by tiers).
- No new dependency; provenance n/a.
