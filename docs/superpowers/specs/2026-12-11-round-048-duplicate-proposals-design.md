# Round 48 — re-ingesting a connector record creates a new proposal every time; approving duplicates creates duplicate outcomes

## The flaw

Connector sync is routinely re-run. The documented contract
(`docs/connectors.md:257-258`) promises: "Drafts carry a `discriminator`
(the stable key of the source record) so re-ingesting the same source
record does not create a duplicate proposal." No such dedup exists at any
layer:

- `mapping.py:110` sets `discriminator=record.id`, and
  `IngestRecord.id` defaults to a fresh `uuid4` per record
  (`models.py:52`) — the "stable key" changes on every ingest, and
  nothing consumes it anyway (the CLI propose loop never passes it
  anywhere).
- `ODIService.add_evidence` *does* dedupe by fingerprint and returns the
  existing evidence row on re-ingest (verified: same id) — but
  `propose_outcome_from_evidence` (`services.py:2061-2084`) then
  unconditionally runs the strategy and `repo.add_proposal(...)`s a new
  proposal, and `propose_outcomes_from_batch` does the same inline.
- `approve_proposal` writes via `add_outcome`, which has no statement
  dedup — approving two duplicate proposals creates two identical
  scored outcomes.

Verified first-hand on `origin/main` (40aa5cdd9): re-adding identical
evidence returns the same evidence id, but two `propose_outcome_from_evidence`
calls produce two distinct proposal ids with identical statements, and
approving both yields **2 outcomes** for one job. Every connector
re-sync therefore spams the proposal queue unboundedly, and one
double-approval double-counts the outcome in landscape, segmentation,
and scoring.

Screened: no round 1–47 branch touched the propose/dedup paths (rounds
20/33 touched survey/demo loading; round 23 touched mapping *routing*,
not ingest identity).

## Root cause

Identity was modeled at the wrong layer. Evidence dedup exists by
fingerprint, so the *record* is stable across re-ingests — but proposals
are keyed by nothing: `propose_outcome_from_evidence` treats each call
as a fresh request rather than deriving the proposal from the evidence
identity it already resolved. The `discriminator` field was documented
as the stable-key mechanism but populated with the one unstable value
available (per-ingest uuid), and never wired to any dedup check — a
documented invariant with no enforcement point.

## Why it matters

Silent integrity decay on a routine operation: proposal queues fill
with identical duplicates (reviewer fatigue, accidental double-approval),
and duplicated scored outcomes corrupt every downstream derivation
(opportunity rankings, segments, strategies) that trusts outcome counts.
The documentation actively promises the protection that doesn't exist,
so operators reasonably re-sync connectors without fear — and accumulate
duplicates.

## Decision

Make proposing idempotent per evidence, and make the discriminator
actually stable:

1. **`propose_outcome_from_evidence` returns the existing pending
   proposal** when one already exists for the evidence: before running
   the strategy, look up `PROPOSED`-status proposals for this
   `evidence_id` (via the repository's status-filtered listing) and
   return the existing one unchanged. A second call on re-ingest is a
   no-op returning the same proposal id — mirroring `add_evidence`'s
   fingerprint-dedup-return-existing pattern in the same service.
2. **`propose_outcomes_from_batch` applies the same check per record**,
   returning the existing proposal for already-proposed records instead
   of minting a duplicate (batch results still contain one proposal per
   record, now without growth on re-runs).
3. **Derive `discriminator` from stable source fields** in
   `mapping._draft_from_record`: first non-empty string among raw
   `uri`, `url`, `html_url`, `link` (the same source fields the URL
   extraction already consults), falling back to `record.id` only when
   the source carries none. The documented field becomes what the docs
   claim, ready for any future fingerprint-level use, with no behavior
   change for records lacking stable fields.

Approved/rejected proposals do not block re-proposal: only `PROPOSED`
status dedupes, so after a rejection a fresh proposal can still be
created deliberately (matching the review loop's semantics).

## Non-goals

- No change to evidence fingerprint dedup, strategy behavior, approval
  flow, or `add_outcome` (duplicate *statements* from genuinely distinct
  evidence remain possible by design — this round dedupes per-evidence
  proposals, not semantic near-duplicates).
- No discriminator-based dedup at ingest time (evidence fingerprint
  already covers identity; discriminator is corrected as documented
  metadata, not made load-bearing yet).
- No CLI output wording change (the propose loop will now echo the
  existing proposal on re-ingest rather than a fresh one).

## Reuse

- `add_evidence`'s dedupe-and-return-existing pattern in the same
  service class (`services.py:1495-1506`) — proposal creation mirrors it.
- Repository's existing status-filtered `list_proposals(status=...)`
  for the pending lookup; no new query surface.
- The mapper's existing raw-field extraction (`url`/`html_url`/`link`/
  `uri` chain in `_draft_from_record`) extended to the discriminator.
- Existing outcome-mapping tests and fixtures as regression base.
- No new dependency; provenance n/a.
