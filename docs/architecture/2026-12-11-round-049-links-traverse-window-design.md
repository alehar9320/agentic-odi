# Round 49 — `links_traverse` returns the oldest window, not the newest

## The flaw

`links_traverse` (`apps/mcp-server/src/agentic_odi_mcp_server/mcp_server.py:2367-2428`)
documents its contract in its own docstring: results are newest
`created_at` first (id tiebreak), and "`limit` bounds the whole answer,
never each direction."

The implementation violates the first half whenever more links exist than
`limit`: for each direction it calls
`repository.list_links(..., limit=limit)`, and both repository
implementations return links in **insertion order** sliced by `page()`
(`repository.py:1237-1246` filters `self.links.values()` in dict order;
SQLite mirrors it). Traversal then sorts that oldest-first fetched window
newest-first and truncates to `limit` — so the answer is the newest of
the *oldest* `limit` links per direction. Links beyond the first `limit`
per direction are permanently invisible to traversal, no matter how
recent they are.

Verified by execution (scout repro, mirrored in this round's RED test):
6 outgoing links `out-0…out-5` created in order, `links_traverse` with
`limit=3` returns `['out-2', 'out-1', 'out-0']` instead of the newest
three `['out-5', 'out-4', 'out-3']`.

Screened: rounds 4/10/11 touched `mcp_server.py` for token issuance/gating
only; no round touched traversal ordering or repository paging semantics.

## Root cause

Order-of-operations inversion: the limit is applied at fetch time (in
insertion order) and the newest-first ordering is applied afterwards to
whatever survived. Limit-then-sort answers "the newest of the oldest N";
the documented contract ("newest first, limit bounds the answer") requires
sort-then-limit over the full per-direction set. The two repository
`list_links` implementations share the insertion-order+page behavior, so
the bug is backend-independent and lives entirely in the traversal tool's
fetch strategy.

## Why it matters

`links_traverse` is how agents answer "what is this connected to, most
recently?" — the freshness-ordered neighbourhood view over the graph.
Returning the oldest window makes recent connections invisible: new
evidence linked this week never surfaces once an entity has `limit`
older links, silently and deterministically. Agents then reason over a
stale neighbourhood while believing they saw the newest state — the
exact failure the docstring's ordering promise was written to prevent.

## Decision

Fetch unbounded per direction, then apply the existing sort and limit:

- In `links_traverse`, drop `limit=limit` from both `list_links` calls
  (fetch the full per-direction sets), keep the existing two-step stable
  sort (`id` ascending, then `created_at` descending) and the existing
  row-building loop that already stops at `limit` rows total. The limit
  once again bounds the whole answer, never each direction's fetch.
- `list_links` repository semantics (insertion order + paging) are
  unchanged: other callers (`links_list`) depend on that contract, and
  traversal is the only caller that needs newest-first over the full set.

Per-entity link counts are small (links are per-source/target pairs an
agent created), so fetching the full direction sets is the same scale
the current code already sorts/truncates in memory; no new repository
query surface is introduced.

## Non-goals

- No change to `list_links` ordering/paging semantics or to `links_list`.
- No pagination cursor added to `links_traverse` (limit semantics today
  are "newest N overall"; offset support is a separate feature).
- No change to row shape, direction handling, or relationship filtering.

## Reuse

- The traversal's existing stable two-key sort (id, then created_at desc)
  and its existing limit-break row loop — only the fetch bound moves.
- Repository `list_links` unbounded (`limit=None`) mode already supported
  by both implementations.
- Existing traverse pins (`test_links_traverse_*`, including the
  both-directions-one-limit test) as regression base.
- No new dependency; provenance n/a.
