# Round 35 — `verify.py --changed` silently verifies the wrong file set when the base ref doesn't resolve

## The flaw

`scripts/verify.py` is the documented pre-PR merge bar: `--changed` selects
which checks CI-equivalent verification runs locally, based on the diff
against a base ref (default `origin/main`). Its own module docstring states
the contract (lines 13–15): a diff that selects no check must be a failure;
selection must never turn unverified work into a pass.

`get_changed_files` (lines 143–170) breaks that contract with a silent
fallback chain:

1. `git diff --name-only {base}...{head}` — if that fails for *any* reason
   (typo'd `--base`, shallow/agent clone with no `origin/main` ref, no
   merge base), it retries two-dot `{base} {head}`.
2. If that also fails, it retries `git diff --name-only HEAD` — **unstaged
   working-tree changes only** — and returns whatever that lists, with no
   warning anywhere in the output.

Verified in a temp repo (one committed file + one unstaged edit):
`get_changed_files("no-such-ref-xyz", "HEAD")` silently returned the
unstaged file. The gate then maps *that unrelated set* to targets and can
print `PASSED (--changed)` having checked almost nothing related to the
branch — in exactly the shallow sandbox/agent clones where a missing
`origin/main` is most likely. The empty-diff refusal in `_run_steps` does
not save this: the fallback manufactures a non-empty, wrong file set.

Related same-file lie (scout-verified): `BUDGET_CEILING_SECONDS = 300` is
printed in every tier banner as a "per-command ceiling", but `run_cmd`
(lines 129–140) passes no `timeout=` to `subprocess.run` — a hung step
hangs the gate forever, and the printed budget is unenforced fiction.

## Root cause

The fallback chain was written for developer ergonomics ("just show me
something sensible" when git ref juggling fails locally), trading the
gate's core invariant — *the file set must be the branch diff, or the run
must fail* — for a best-effort guess. Because the guess is silent, the
failure mode is indistinguishable from a real pass in logs. The timeout
has the same shape: the budget was documented in banners/constants but
never wired into the one place it must live (`subprocess.run`).

## Why it matters

`--changed`/`--default` are the bars every round of this very audit loop
(and every contributor) runs before opening a PR, per
`.agents/workflows/test.md`. A gate that can go green by verifying an
unrelated unstaged file — precisely in the fresh-clone/agent environments
where refs are most likely missing — silently un-verifies the merge bar.
An unenforced ceiling similarly means the documented agent time budget
(10–30 min) can be exceeded by a single hung command with no failure
signal.

## Decision

Fail loud on unresolvable refs; enforce the printed ceiling:

1. **`get_changed_files` resolves both refs up front**
   (`git rev-parse --verify {ref}^{commit}`) and raises `ValueError`
   naming the offending ref when either does not resolve. It then runs
   the single three-dot diff `{base}...{head}`; a non-zero exit (e.g. no
   merge base) also raises `ValueError` carrying git's stderr. The
   two-dot and working-tree fallbacks are deleted — there is no sensible
   automatic substitute for "the branch diff".
2. **`verify_changed`/`verify_default` catch that `ValueError`**, print
   `ERROR: …` naming the ref plus the remedy (fetch the base ref, or pass
   an explicit `--base`), and return 1 — the same fail-loud shape as the
   existing empty-diff and unmapped-file refusals.
3. **`run_cmd` enforces `BUDGET_CEILING_SECONDS`** via
   `subprocess.run(..., timeout=BUDGET_CEILING_SECONDS)`;
   `subprocess.TimeoutExpired` maps to exit code 124 (the conventional
   timeout status) with an elapsed/error line, so `_run_steps` marks the
   tier FAILED instead of hanging. The ceiling remains the single module
   constant the banners already print.

Behavior on the happy path is unchanged: resolvable refs produce exactly
the same three-dot file set as today, and fast commands are unaffected by
the timeout.

## Non-goals

- No change to target mapping, tier plans, or the CI-coverage contract
  (`test_verify_ci_parity.py` must stay green untouched).
- No new CLI flags: `--base`/`--head` already exist; the remedy text
  points at them and at `git fetch`.
- No total-budget enforcement across steps (the 30-min total remains a
  printed budget, as today; this round enforces the per-command ceiling
  that is printed as a ceiling).

## Reuse

- `git rev-parse --verify` ref resolution (same git CLI the function
  already shells out to) instead of hand-rolled ref parsing.
- The existing fail-loud pattern in `verify_changed`/`verify_default`
  (print ERROR…, return 1) used for empty diffs and unmapped files.
- `subprocess.run(timeout=…)` stdlib mechanism; 124 follows the existing
  synthetic-code convention in `run_cmd` (127 for spawn errors).
- Existing `tests/scripts/test_verify.py` harness (imports `verify`
  directly) extended with temp-repo selection tests.
- No new dependency; provenance n/a.
