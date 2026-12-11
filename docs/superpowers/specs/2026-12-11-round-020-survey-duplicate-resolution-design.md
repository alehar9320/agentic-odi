# Round 20 design: duplicate respondents must be caught after reference resolution

**Status:** approved by the round directive (fresh audit candidate;
`install.ps1` parity remains deferred — still no PowerShell runtime
here to validate it). Fresh branch from `origin/main`; PRs
#1448–#1470 screened.

## Screening

Rounds 1–19: core trust/strategy, MCP gate, studio chat, CLI
token/updater/installer, REST origin/async, marketplace
identity/fetcher/async, key fill/echo, token unification/convergence,
preset badge, doctor probes, replay visibility. `survey.py`'s
`aggregate_survey` resolution path was touched by none of them (round 2
touched retained-input *deletion* ordering in `services.py`, not survey
parsing/aggregation).

## The flaw

Survey import has two entry paths with two different duplicate rules:

- **Plan path** (`plan_survey`, used by `get_survey_import_plan` /
  `commit_survey_import`): resolves each row's reference to an outcome id
  first, then dedupes on `(outcome_id, respondent)` (`survey.py:262-275`).
  Correct.
- **Direct path** (`parse_survey` + `aggregate_survey`, used by
  `ODIService.import_survey`, `services.py:866-868`): `parse_survey`
  dedupes on the *raw* reference string (`survey.py:339`), and
  `aggregate_survey` resolves references to ids
  (`survey.py:366-381`) **without deduping again**.

A respondent who answers twice for the same outcome — once by
`outcome_id`, once by `outcome_statement` — therefore slips past
`parse_survey` (different raw keys), resolves to the same outcome in
`aggregate_survey`, and is counted twice: `n` inflated, means/percentiles
skewed, and the retained paired inputs behind the band contain both rows
(round 2's retention keeps them faithfully). The import's own contract is
explicit that "a repeated respondent is a conflict, not an overwrite"
(`survey.py:269-270,342-343`) — the direct path breaks it whenever the
two rows use different reference kinds.

Reproduced on `origin/main`: rows `(o1, r1, 8/4)` by id and
`(statement-of-o1, r1, 2/10)` by statement parse cleanly and aggregate to
`n=2, importance_mean=5.0` — one respondent counted as two, with the mean
of their two conflicting answers.

Refutation checked: "CSV imports use one reference column" — true for a
single CSV file (one header), but `import_survey` also accepts JSON rows
via MCP/CLI where each row carries its own keys, which is exactly the
mixed-kind shape. The plan path already handles it correctly; the direct
path is the odd one out.

## Decision

**Dedupe where resolution happens.** `aggregate_survey` gains the same
post-resolution check `plan_survey` performs: iterate resolved
`(outcome_id, response)` pairs, key `(outcome_id, respondent)`, raise
`ValidationError` (same message shape as `parse_survey`) on a repeat
*before* aggregating. `parse_survey`'s raw-ref check stays as the early,
context-free guard for same-kind duplicates. No signature changes; the
plan path is untouched (already correct).

## Reuses

```text
Reuses: plan_survey's resolved-id dedupe rule and message shape (survey.py:262-275), parse_survey's respondent normalization (strip, row-<n> default)
Near-duplicates considered: none — the fix inserts plan_survey's existing rule at the resolution point aggregate_survey already owns
New code and why: one seen-set loop in aggregate_survey; resolution is the layer parse_survey lacks (it has no id_by_statement)
Provenance: n/a — nothing copied
```

## Non-goals

- Normalizing respondent identity beyond today's exact string (case/
  whitespace variants remain distinct, as in both existing paths).
- Changing `plan_survey`, retained-input handling (round 2), or band
  computation.
- `install.ps1` signature parity (deferred: no PowerShell runtime in
  this sandbox to validate it, CI exercises it only post-release;
  recorded in the PR body as the standing follow-up).

## Verification

Red-first tests in `test_survey.py` (mixed-kind duplicate raises;
same-respondent different outcomes still aggregate; anonymous rows still
count separately), then core survey/trust suites,
`verify.py --changed`, and `--default` with honest reporting.
