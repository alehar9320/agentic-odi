# Round 80 — Dismissed memory observations permanently suppress re-stated facts

## The flaw

`StudioMemory.add_observation` dedupes on
`(subject_type, subject_id, text)` only (`memory.py:941-955`,
`_find_observation` at 980-992) — ignoring `kind`, `status`, `data`, and
provenance. On a hit it refreshes only `confidence`/`updated_at` and
returns the existing row. `_find_observation` has no status filter and
returns the earliest matching row.

So a fact the person dismissed, when honestly re-stated later, returns the
**still-dismissed** row with its old kind — invisible to
`list_observations()` (default excludes dismissed) and excluded from
`memory_context()`. Reproduced first-hand on `origin/main`:

```
first: constraint suggested 0.4
after dismiss: dismissed
re-added (preference, 0.95): same_id=True kind=constraint status=dismissed confidence=0.95
visible_default: []        in_memory_context: False
```

The re-statement is silently swallowed by its own dismissed history.
Dismissal was the person's verdict on that *assertion at that time*; it
must not veto every future re-assertion of the same text forever.

## Root cause

Dedupe identity was modeled on claim text alone, conflating "the same
active fact asserted twice" (dedupe correctly) with "a fact asserted
again after dismissal" (a new assertion). Status — the lifecycle field
that decides visibility — was not part of the dedupe contract, so the
earliest, deadest row always won.

## Decision

Dismissed rows do not participate in dedupe:

- `_find_observation` returns only non-dismissed matches
  (`status != 'dismissed'`), preferring the earliest active row as today.
- Re-adding text whose only prior row(s) are dismissed inserts a **new**
  row carrying the caller's kind/data/status/confidence/provenance;
  the dismissed row remains in the store as audit history (still
  reachable via `list_observations(include_dismissed=True)`).
- Active-row hits keep today's semantics exactly: refresh
  confidence/timestamp, return the active row, preserve its lifecycle
  (a suggested re-add never downgrades a confirmed row).

## Non-goals

- No resurrection-in-place of dismissed rows (history stays honest).
- No change to kind semantics on active dedupe hits (existing pinned
  behavior; different-kind same-text while active remains one row).
- No change to dismissal/listing/context filters themselves.

## Reuse

- Existing `_find_observation` query (one status clause added to both
  branches) and `add_observation` insert path unchanged.
- Existing observation tests in `test_studio_memory.py` (dedupe,
  dismissal, context visibility) extended with re-statement pins.
- Screened rounds 1–79: memory dedupe untouched (round 37 cleared
  brief/shares/conversations on forget — distinct site).
