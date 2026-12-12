# Round 95 — Marketplace `limit` means two different things depending on path (area starvation + negative-slice leakage)

## The flaws

Two limit-semantics defects in the marketplace stack, verified first-hand
on `origin/main`:

1. **Area filter applied after limit** — `StudioMarketplace.search`
   (`apps/studio-api/.../studio/marketplace.py:38-44`) calls
   `service.search(query, limit)` and only then filters by `area`. With
   six `alpha` listings ahead of six `beta` listings,
   `search(area="beta", limit=6)` returns **0** results although six
   beta listings exist. The HTTP route validates `limit` (ge=1), so this
   is reachable by any studio client filtering by area: the shelf looks
   empty for areas whose listings sit past the first page.

2. **Negative limits slice from the tail on cache/featured paths** —
   `MarketplaceService.featured` (`marketplace.py:400`) and `_filter`
   (lines 386/394) slice `[:limit]` unguarded. `featured(-1)` returns
   17 of 18 presets; `featured(-5)` returns 13. The live provider path
   clamps to `[1, MAX_LIMIT]` (`_request`, line 212), so the same
   `limit=-1` means "1 result" online and "all but last" offline — the
   contract changes with the network.

## Root cause

Limit was treated as a transport parameter (how many rows to fetch) at
every layer, never as the result contract it is at the API boundary
("return at most N matching listings"). Whoever slices last defines the
semantics, and the layers disagree: provider clamps low, service slices
raw, adapter filters post-slice.

## Decision

One contract, enforced at the slicing sites:

- `StudioMarketplace.search`: when an area filter is present, fetch up
  to `MAX_LIMIT` candidates from the service, filter by area, then slice
  to the clamped limit. The over-fetch is bounded by the same
  `MAX_LIMIT` the HTTP layer already allows; unfiltered searches keep
  today's single-page behavior.
- `MarketplaceService.featured` and `_filter`: slice with
  `max(limit, 0)` so negative limits yield `[]` on every path (the
  provider's online clamp to ≥1 stays as-is for the registry transport).

## Non-goals

- No change to router validation (`ge=1, le=MAX_LIMIT`) — HTTP callers
  already cannot send negative/zero limits; this hardens the library
  contract underneath them.
- No pagination cursor work (over-fetch within the existing cap only).
- Search matching semantics (substring over name/title/summary) untouched.

## Reuse

- Existing `MAX_LIMIT` cap constant from `agentic_odi_connectors.marketplace`
  (already imported sibling `DEFAULT_LIMIT` in the adapter).
- Existing provider clamp as the online-path precedent.
- Screened rounds 1–94 by diff: marketplace rounds (4 slug trust, 41 env
  expansion) touched trust/transport, never limit slicing or the studio
  adapter's filter order.
