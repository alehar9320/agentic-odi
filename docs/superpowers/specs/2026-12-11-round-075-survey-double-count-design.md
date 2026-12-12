# Round 75 — Survey import double-counts respondents referenced by both id and statement

## The flaw

`parse_survey` dedupes respondents on the **raw** reference
(`survey.py:339`, `key = (ref, respondent)`) before resolution.
`aggregate_survey` then resolves references and aggregates without ever
re-checking duplicates.

The same respondent named once by `outcome_id` and once by
`outcome_statement` (both resolving to the same outcome) produces two
distinct pre-resolution keys, so both rows are accepted and counted.
Reproduced first-hand on `origin/main`: 15 distinct respondents × 2
reference forms → stored `importance_n=30`, `satisfaction_n=30`,
confidence `measured` — 15 people recorded as 30, crossing the measured
threshold (`trust.py` `MEASURED_SAMPLE_THRESHOLD`) on fabricated sample
size. Scores downstream (means are unaffected by exact-duplicate values,
but `n`, bands, and confidence class are) overstate evidence strength.

## Root cause

Duplicate detection lived at the wrong layer of the pipeline: parse time
knows only raw refs (id vs statement are different strings for the same
outcome), while resolution — where identity becomes comparable — never
re-checked. The dry-run planner (`plan_survey`, `survey.py:263`) already
dedupes post-resolution; the write path (`import_survey`) was never given
the same check.

## Decision

Dedupe **post-resolution** in `aggregate_survey`, mirroring the existing
conflict semantics:

- During resolution, track `(outcome_id, respondent)`; a repeat raises
  `ValidationError` ("a repeated respondent is a conflict, not an
  overwrite" — same wording family as parse/plan), failing the whole
  import with no partial write (aggregate_survey's existing contract).
- `parse_survey`'s pre-resolution check stays (fast fail for same-ref
  duplicates, pinned behavior unchanged).
- Distinct respondents, and the same respondent answering *different*
  outcomes, are unaffected.

## Non-goals

- No change to `plan_survey` (already correct) or to resolution exactness.
- Anonymous rows (`row-<n>` respondents) can't collide across ref forms —
  each gets a unique synthetic respondent; unchanged.
- No fuzzy respondent identity (case/whitespace normalization) beyond the
  existing parse-time strip.

## Reuse

- `plan_survey`'s post-resolution `(outcome_id, respondent)` key — the
  write path now matches the dry-run path it should never disagree with.
- Existing conflict error semantics in `parse_survey`/`plan_survey`.
- Screened rounds 1–74: round 48 deduped evidence proposals, round 20
  post-resolution survey duplicates on the *plan* side — the
  `aggregate_survey` write path is a distinct site.
