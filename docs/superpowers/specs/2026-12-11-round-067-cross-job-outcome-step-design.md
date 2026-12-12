# Round 67 — Outcome accepts a step belonging to another job

## The flaw

`ODIService.add_outcome` (`services.py:1100-1101`) and
`add_customer_outcome` (`services.py:1225-1226`) check only that `step_id`
*exists*:

```python
if step_id is not None and self.repo.get_step(step_id) is None:
    raise StepNotFoundError(step_id)
```

Neither checks `step.job_id == job_id`. Reproduced first-hand on
`origin/main`: Job A + Job B, step on B →
`add_outcome(A, …, step_id=B-step)` succeeds; the outcome then appears under
`get_outcomes(A, step_id=B-step)`, corrupts step-grouped segmentation (the
cluster is built on a foreign step), and misstates which job's map the
evidence supports.

## Root cause

Existence-only validation where ownership coherence was required. The
precedent already exists in the same service: `add_evidence`
(`services.py:1466-1467`) raises `ValidationError("step_id does not belong
to job_id")`, and `_validate_study_scope` (line 1209) enforces the same
ownership rule for studies. The outcome paths never got the check.

## Decision

Shared coherence guard applied at both outcome entry points:

```python
def _require_step_of_job(self, job_id: str, step_id: str | None) -> None:
    if step_id is None: return
    step = self.repo.get_step(step_id)
    if step is None: raise StepNotFoundError(step_id)
    if step.job_id != job_id:
        raise ValidationError("step_id does not belong to job_id")
```

`add_customer_outcome` reuses it verbatim — one rule, one message, mirroring
`add_evidence`. Missing-step semantics (`StepNotFoundError`) unchanged.

## Non-goals

- No repository-layer changes (both backends inherit via the service).
- No retroactive repair of already-cross-linked rows (migration concern,
  out of scope; the guard stops new ones).
- `update_outcome` step reassignment coherence is a distinct site; not
  touched here (screened for a future round if present).

## Reuse

- `add_evidence`'s exact error/message; `_validate_study_scope` ownership
  precedent in the same class.
- Screened rounds 1–66: rounds 21/24 touched `update_*` validation in
  `repository.py`/`services.py` (distinct sites); round 67 is add-path
  step/job coherence.
