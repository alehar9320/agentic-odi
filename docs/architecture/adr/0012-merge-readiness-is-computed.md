# 0012 — Merge readiness is computed from the check suite, not waited for as a label

- **Status:** proposed
- **Date:** 2026-12-01

## Context

Issue [#1267](https://github.com/alehar9320/agentic-odi/issues/1267) measured the
merge path against `main` on 2026-11-20: zero pull requests carrying
`ai-merge-safe`, zero carrying `ai-merge-authorized`, zero open pull requests
carrying `ready-for-merge`, and none of the green ones armed. Four separate
failures held it up.

1. `scripts/pr_ai_merge.py` applied `ai-merge-safe` with `GITHUB_TOKEN`, and
   `pr-ai-merge-act.yml` waited for a `labeled` event. GitHub creates no
   workflow run for events caused by `GITHUB_TOKEN`, so the cascade that was
   supposed to produce every downstream label never started.
2. `pr-ai-authorize.yml` and `pr-ai-merge-act.yml` keyed `concurrency` on
   `github.ref`, which is `refs/heads/main` in every `workflow_run` and
   `schedule` context. Each pull request's run cancelled the previous one.
3. `label-merge-conflicts.yml` applied `ready-for-merge` only when
   `mergeStateStatus` was `clean`. GitHub reports `UNSTABLE` while any
   non-required check is red, and `End-to-end` is exactly that. The label was
   therefore unreachable, and the gate that required it could never pass —
   the merge path was stricter than branch protection.
4. The six-hourly backstop called `gh pr list` without `--limit`, so it saw at
   most thirty rows.

ADR 0009 already established that "green" means `compute_ci_state()` over the
required checks, with `End-to-end` advisory. Nothing in the path honoured that
definition at the arming step.

## Decision

Readiness is computed from facts, never read from a label or a merge-state
enum. `compute_merge_readiness()` in `scripts/pr_ai_authorize.py` returns a
frozen `MergeReadiness` and is ready only when the required checks are green,
`mergeable` is true, the pull request is open, non-draft, targets `main`, and no
human-override label (`do-not-merge`, `needs human review`) is present. Unknown
facts fail closed. An advisory failure is a note, never a reason.

One workflow, `.github/workflows/pr-merge-autopilot.yml`, owns `merge-conflict`,
`ready-for-merge`, `ai-merge-safe`, `ai-merge-authorized` and the arming state.
It wakes on pull request activity, on `CI` and `PR guardrails` completing, and on
a fifteen-minute schedule — never on a `labeled` event. Concurrency is keyed on
the pull request or head commit with `cancel-in-progress: false`, every
`gh pr list` passes `--limit`, and a pull request that edits the autopilot is
never armed: it carries `do-not-merge` until a human lands it.

`--decide <n> [--json]` prints the decision and the label and arming changes it
implies, and performs no mutating call, so a decision can be reproduced by hand.

## Consequences

Readiness no longer depends on a label event GitHub does not deliver, and an
advisory red check cannot block a merge branch protection would allow. The
decision is one pure function with a single owner, so a test can pin every
gate. `--decide` makes a wrong decision debuggable without changing state.

The old four-workflow cascade stays in the tree until the autopilot has landed
one real pull request; until then, manual `workflow_dispatch` defaults to a dry
run and automatic triggers stay in dry-run mode until
`AGENTIC_ODI_MERGE_AUTOPILOT_WRITE=true` is set, so the two paths cannot fight.
The autopilot also enforces the `scripts/pr_ai_merge.py` trust gates before
granting `ai-merge-safe` / `ai-merge-authorized` or arming auto-merge. Deleting
the old workflows, and their pin tests, is the follow-up that completes #1267. `compute_merge_readiness()` also
has to be kept in step with the ruleset by hand: it reads check names the
repository cannot see, which is the same limitation ADR 0009 records.

## Alternatives considered

**Keep the label cascade and add a `ready-for-merge` writer that ignores
`mergeStateStatus`.** That fixes root cause 3 alone and leaves the
`GITHUB_TOKEN` label-event deadlock and the shared concurrency group in place.

**Trigger the existing workflows on `workflow_run` only.** The backstop already
did that every six hours; the failure was the unreachable label and the
cancellation, not the trigger alone.

**Treat `mergeStateStatus == clean` as readiness.** It is stricter than branch
protection, because any red advisory check makes it `UNSTABLE`, and it is the
exact definition that made the gate unreachable.

**Merge from a bot account on a schedule with no labels at all.** Labels are how
humans read and override the path; removing them removes the override surface.
