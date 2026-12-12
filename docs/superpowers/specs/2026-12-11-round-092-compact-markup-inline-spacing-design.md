# Round 92 — `_compact_markup` deletes rendered inline spaces on MCP-reference/schema pages

## The flaw

`_compact_markup` (`website/tools/build_site.py:239-251`) is the compactor
for the generated MCP-reference and ODI-schema guide bodies
(`_guide_body`, lines 273/277). It splits out `<pre>`/`<code>` spans, then
naively regex-collapses `>\s+<` → `><` and `.strip()`s every other segment.
Both operations destroy rendered inline spacing. Verified first-hand:

```
<p>Use <a href="/x">the tool</a> <strong>daily</strong> now</p>
  -> <p>Use <a href="/x">the tool</a><strong>daily</strong> now</p>   ("tool daily" merges)
<p>Use <code>odi</code> now</p>
  -> <p>Use<code>odi</code>now</p>                                     (both spaces lost)
```

The module already solved this correctly for full pages: `compact_html`
delegates to `_collapse`, which drops whitespace only between block-level
tags or at block edges and turns other line-spanning runs into one space.
`_compact_markup` is an older, divergent compactor that never got the
block-aware treatment.

## Root cause

Regex compaction (`>\s+<`) cannot distinguish rendered inline spaces
(between `</a>` and `<strong>`, around inline `<code>`) from never-rendered
inter-block whitespace. Per-segment `.strip()` additionally eats the spaces
adjacent to protected spans at every split boundary.

## Decision

Make `_compact_markup` block-aware by reusing `_collapse`:

- Protected `<pre>`/`<code>` spans stay byte-identical (existing split).
- Every other segment goes through `_collapse` (drops whitespace between
  block tags / at block edges, newline runs → one space, single-line
  inline spaces preserved).
- No per-segment `.strip()`; only the whole result's ends are stripped,
  preserving spaces adjacent to protected spans.

`_collapse` is defined later in the module; Python resolves it at call
time, so no restructuring is needed.

## Non-goals

- No change to `compact_html` (full-page path) or protected-block set.
- No template/markup content changes.
- Output bytes change only where spaces were wrongly deleted (the fix);
  no committed `dist/` exists to regenerate (build output is generated).

## Reuse

- `_collapse` — the module's own block-aware whitespace policy, already
  used by `compact_html` for every other page.
- Existing `test_docs_render.py` compaction pins for `compact_html`
  extended to `_compact_markup`.
- Screened rounds 1–91 by diff: Round 51 fixed fence-language escaping in
  `markdown_render.py`; Rounds 39/42/60 touched `build_site.py` out-dir,
  slug containment, and ledger validation — compaction untouched.
