# Round 142 — `odi demo clear` deletes the user's own rows via cascade — despite promising not to

## The flaw

`clear` (`apps/cli/src/agentic_odi_cli/demo.py:70-89`) promises "Remove only
the rows tagged `origin="demo"`; user rows are untouched" and prints
"You own rows were left untouched" — but it deletes demo parents through
the repository's cascading deletes, which remove **all** children of a job
or step regardless of origin (`sqlite_repository.py` `JOB_DELETED` /
`STEP_DELETED` handlers: outcomes, customer outcomes, extracted
candidates, alternatives, interviews+quotes+candidates by `job_id`;
outcomes/customer outcomes/extracted candidates by `step_id` — evidence is
unlinked, not deleted). Verified first-hand on `origin/main`:

```
load_demo(repo); add user outcome user-outcome-1 on demo-job-1/demo-step-1
before: 41 outcomes, user present: True
odi demo clear --yes -> exit 0, "Removed 61 demo rows. Your own rows were left untouched."
after: 0 outcomes, user present: False
```

Silent data loss of user-created rows (outcomes, customer outcomes,
candidates, interviews/quotes under the demo job or step) in the one
command whose only promise is that user rows survive — and the printed
count doesn't even include the collateral deletions. The existing pin
(`test_clear_removes_only_demo_rows`) creates the user's own row on a
*separate* job, so the cascade path is never exercised.

Screening: CLI `demo.py` is touched by zero of 141 prior round branches;
R033 touched core `demo.py` load-overwrite only (the clear cascade is a
different function/file). `sqlite_repository.py` cascade semantics are
intentional for genuine job/step deletion and are not changed here.

## Root cause

Origin filtering happens only at the top-level delete calls; the
repository cascades below them are origin-blind by design (a job deletion
must not leave orphans). Clear composes "delete only demo rows" out of
primitives whose transitive effects it never accounts for, so any user row
attached to the demo workspace is destroyed as a side effect — while the
count and the promise both claim otherwise.

## Decision

Fail closed at the clear seam — preflight before deleting anything:

- Before any deletion, collect every non-demo row the demo deletions
  would destroy or unlink, mirroring the cascade scopes exactly:
  non-demo steps/outcomes/customer outcomes/extracted candidates/
  alternatives/interviews referencing a demo job (or demo step, where the
  cascade scopes by step), plus non-demo evidence referencing a demo
  job/step/outcome (the cascades unlink those references, which also
  violates "untouched").
- If any exist: print an error naming them (capped list) and the remedy
  ("Move or delete them first"), exit 1, delete nothing — no partial
  clear, no silent detachment of user data (detaching would rewrite user
  rows' linkage without consent and orphan outcomes whose `job_id` is
  required).
- If none exist: delete exactly as today, same count and message.

The repository cascades themselves are unchanged — genuine job/step
deletion by the user must still clean up children; only the demo-clear
composition gains the guard.

## Atomic steps

1. RED pin in `apps/cli/tests/test_demo_cli.py`: load demo, add a user
   outcome on the demo job/step via the service, `demo clear --yes` →
   exit nonzero, output says nothing was removed, user outcome and demo
   rows all still present. Confirm silent deletion first.
2. GREEN in `demo.py` `clear()`: preflight blocker collection mirroring
   both cascades; abort with named blockers before any deletion.
3. Run demo CLI + core demo suites + `ruff check`/`ruff format`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The cascades' own deletion scopes as the blocker definition (no new
query semantics invented) and the CLI's existing error-exit idiom
(`typer.echo(..., err=True)` + `Exit(1)`). No repository change.
