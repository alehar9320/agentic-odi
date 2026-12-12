# Round 66 — Fabricated evidence id from tool arguments is labelled "cited"

## The flaw

`EvidenceIndex.ingest` (`apps/studio-api/.../studio/claims.py:350-380`)
remembers snapshots from **tool arguments** as well as results:

```python
for key in ("evidence_id", "id"):
    ...
    self.remember(EvidenceSnapshot(value.strip(), value.strip(), ""))  # placeholder
evidence_ids = arguments.get("evidence_ids")  # same placeholder treatment
```

`resolve()` (line 382) trusts the snapshot map before the store resolver, so
an id the model merely *asserted* — e.g. `get_evidence` called with a
fabricated `evidence_id`, tool returns `{"error": "not found"}` — resolves to
a placeholder snapshot and `split_claims` classifies the sentence `cited`,
complete with a label chip naming the invented record.

Reproduced first-hand on `origin/main`:
`EvidenceIndex(resolver=lambda eid: None)`, ingest argument
`fabricated-1` + error result → `resolve` returns a snapshot;
`split_claims("Users abandon onboarding… [[ev:fabricated-1]].")` →
`cited`. Also cited with no resolver at all.

## Root cause

Trust-boundary inversion: tool *arguments* are model-controlled assertions;
tool *results* are store-derived facts. Ingest treated both as evidence of
existence, and `resolve` checked the polluted snapshot map before the
authoritative resolver. The hallucination the claim contract exists to catch
was rendered as evidenced.

## Decision

Evidence enters the index from results only:

- `ingest` remembers snapshots parsed from `result_text` records
  (`_records`/`_snapshot_from_record`); argument ids are never remembered.
- `resolve` order unchanged (result snapshots → resolver → None): with
  argument placeholders gone, every snapshot is tool-result-derived, and
  the resolver remains the fallback for records no tool returned.
- Unresolved ids classify `uncited` with `UNKNOWN_EVIDENCE_ID` (existing
  path) — the safe direction.

Existing pins preserved: `list_evidence` result indexing,
`get_evidence` argument+result (result carries the label), resolver-backed
local-store acceptance.

## Non-goals

- No change to marker parsing, statuses, or `MAX_EVIDENCE_PER_CLAIM`.
- `remember()` stays for trusted internal/test seeding; it is ingest of
  arguments that is removed.
- Tools returning non-JSON prose fall back to the resolver (local backend)
  or `uncited` — never to argument trust.

## Reuse

- Existing `_records`/`_snapshot_from_record` result parsing (already the
  result-first path); existing resolver fallback in `resolve`.
- Screened rounds 1–65: no round touched `claims.py` evidence ingestion
  (round 58 bounded chat attachments in the same app, distinct site).
