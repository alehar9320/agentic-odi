# Round 40 — `StoreScoreSampler` always reports unknown sample size, contradicting its own contract

## The flaw

`StoreScoreSampler.sample` (`packages/core/src/agentic_odi_core/spine_stages.py:158-178`)
documents: "The sample size is the outcome's own counts if it carries them;
otherwise it is ``None``". The code hardcodes `sample_size=None`
(line 177) and never reads the counts the `Outcome` model stores
(`importance_n`, `satisfaction_n`, `score_method`).

Consumers emit this field verbatim: MCP `get_outcome_score`
(`mcp_server.py:1773`) and CLI `_get_outcome_score` (`backend.py:1342`)
both return `"sample_size": sample.sample_size`. So every measured
outcome — survey outcomes carrying `importance_n=137, satisfaction_n=42`
— reports `sample_size: null` ("unknown") forever, against the B1 seam
promise in `spine.py:101-105` ("Every score says how many people it came
from"). The provenance dimension the whole score stage exists to surface
is permanently blank.

Verified first-hand on `origin/main` (40aa5cdd9): an in-memory survey
outcome with both counts samples as `sample_size=None`. Screened: no
round 1–39 branch touched `spine_stages.py`.

## Root cause

The sampler was written before outcomes carried sample counts (or as a
stub that outlived its placeholder purpose): the docstring states the
intended derivation, but the body was left returning the `None` sentinel
unconditionally — the same "unknown, not fabricated" idiom used for
missing *scores*, misapplied to a field the stored entity already holds.
No test pinned the counts-present case (the existing sampler test uses a
count-less outcome and asserts `sample_size is None`, which stays true).

## Why it matters

`sample_size` is the field downstream consumers (brief figures, confidence
classification, agent reasoning) use to judge how much to trust a score.
Permanently-null provenance forces every reader into "unknown" handling
for outcomes that *were* measured, defeating the seam's stated purpose
("how many people it came from") and silently downgrading measured
evidence in every brief/score surface. It also makes the stored
`importance_n`/`satisfaction_n` writes (survey import, scoring) pointless
for the one surface designed to report them.

## Decision

Derive `sample_size` from the stored counts with the weakest-dimension
rule the codebase already uses for confidence (`trust.classify_confidence`,
`trust.py:218-234`):

- When `score_method` is not `"estimate"` **and both** `importance_n` and
  `satisfaction_n` are present, `sample_size = min(importance_n,
  satisfaction_n)` — a score is only as sampled as its least-sampled
  dimension (40 importance answers + 2 satisfaction answers is a sample
  of 2, not 40).
- Otherwise (estimate, or either count missing) `sample_size = None`,
  preserving the documented unknown-vs-zero distinction and avoiding the
  round-3 trap of treating a one-sided count as measured.

No consumer changes: MCP and CLI already emit `sample.sample_size`
verbatim and pick up real values automatically.

## Non-goals

- No new `ScoreSample` fields (exposing both counts separately is a
  longer-term schema decision; the weakest-dimension scalar matches the
  existing wire shape and `classify_confidence` semantics).
- No change to `classify_confidence` itself (round 3's territory) — this
  round mirrors its rule in the sampler only.
- No change to scoring/import write paths that populate the counts.

## Reuse

- `trust.classify_confidence`'s weakest-dimension rule and both-counts-
  required + non-estimate conditions (`trust.py:218-234`), quoted in-code
  as the precedent rather than re-deriving a new policy.
- `ScoreSample.sample_size`'s existing `int | None` wire shape and both
  consumer emit sites unchanged.
- Existing count-less sampler pin (`test_spine_stages.py:45-50`) as the
  regression base for the unknown case.
- No new dependency; provenance n/a.
