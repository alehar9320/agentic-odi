# Round 2 design: a rejected update must not delete the retained survey inputs

**Status:** approved by the round directive (next queued flaw from the
Round 1 audit). Fresh branch from `origin/main`; PR #1448 (round 1) screened
and avoided.

## Screening

PR #1448 diff vs `origin/main` (7 files): round‑1 spec/plan,
`strategy.py`, `services.py` Stage 6 gate, `messages.py` Stage 6 guidance,
`test_strategy.py`, `test_segments_service.py`. Round 2 touches
`services.py` again but a different method (`update_outcome`, Stage 2/3 trust
paths) — the shared owner, not a repeat of the round‑1 change.

## The flaw

B3.1 retains the accepted paired survey inputs behind a stored band so the
band can name and reproduce its exact input set
(`trust.py:19-27`): deletion is sanctioned only when the band is invalidated
by an *accepted* write (or the outcome is deleted). The sister rule is
stated for snapshots at `models.py:341-342` — "only written for an
*accepted* mutation; a validation failure creates neither a score change
nor a snapshot" — and `_retain_inputs` follows it: "Called only after the
outcome write succeeded, so a refused or dry-run import retains nothing"
(`services.py:914-918`).

`ODIService.update_outcome` (`services.py:618-677`) breaks the ordering for
deletion. When score/method changes would invalidate the band it calls
`repo.delete_survey_input_set(outcome_id)` at line 670 *before*
`repo.update_outcome(...)` at line 671. The service pre-validates ranges,
statement, note and estimate counts, but not `importance_n >= 1` /
`satisfaction_n >= 1` (model `ge=1`, `models.py:278-283`;
`_reject_estimate_with_a_sample`, `services.py:461-474`, only rejects counts
above 1 on estimates). So `importance_n=0` passes the service, the deletion
event is already appended (SQLite `SURVEY_INPUTS_DELETED`,
`sqlite_repository.py:904-916`; InMemory pop, `repository.py:1062-1063`),
and only then does the repository's `model_validate` refuse the merged
record (`repository.py:680`, `sqlite_repository.py:683`).

Reproduced on `origin/main` (in-memory): import 40 rows (inputs retained,
band present, importance 8.0), then
`update_outcome(id, {"importance": 9.0, "importance_n": 0})` raises
`ValidationError`, importance stays 8.0 and the band stays — but
`get_outcome_inputs()` returns `None`. A rejected write irreversibly
destroyed the provenance that makes the surviving band reproducible.
Refutation checked: "caller error, caller's fault" is exactly what
atomicity forbids; every other invalid field is rejected before any
mutation. The bug is ordering, not the invalid value.

## Decision

**Delete only after the write that justifies it succeeds.** In
`update_outcome`, record that this write invalidates the retained inputs
(the existing band-clearing branch), perform `repo.update_outcome`, check
the result, and only then call `delete_survey_input_set`. This mirrors
`_retain_inputs` (retain only after success) in the opposite direction and
makes *any* repository-level validation failure safe, not just the `*_n`
fields — no new pre-validation surface, no error-type changes.

Accepted path is unchanged: a successful score/method change still clears
the band and deletes the inputs in the same service call, pinned by a
companion test so the ordering fix cannot silently turn into "never
delete".

## Reuses

```text
Reuses: delete_survey_input_set (repository.py:1062, sqlite_repository.py:904), _retain_inputs ordering pattern (services.py:908-918)
Near-duplicates considered: none — no new helper; the ordering fix is local to update_outcome
New code and why: none — no new source file
Provenance: n/a — nothing copied
```

## Non-goals

- Pre-validating `*_n >= 1` in the service (changes error surface/MCP
  mapping; unnecessary for atomicity once ordering is fixed).
- InMemory `update_outcome` spending an event id before validation
  (`repository.py:677`) — a rejected write advancing the input revision is
  a separate inconsistency vs SQLite; recorded as a round candidate.
- Round‑1 residuals (pure-builder disruptive verdict recompute) and the
  Round‑3 queued flaw (missing dimension count classifying as measured).

## Verification

Red-first tests in `packages/core/tests/test_trust_service.py` (rejected
update retains inputs + band + score; accepted update still deletes), then
core suite, `verify.py --changed`, and `--default` before ready-for-review.
