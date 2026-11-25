# 0012 — Require current branches and queue merges

- **Status:** accepted
- **Date:** 2026-11-25

## Context

`main` merges pull requests whose green CI run describes a tree that no longer exists. `.github/pr-guardrails/config.yml` sets `max_behind: 50`, so a branch up to 50 commits behind is only *warned* about by `check_freshness` in `scripts/pr_guards.py` — it returns a warning, never an error. `strict_required_status_checks_policy` is `false` on the `main-requires-ci-green` ruleset, and the merge queue is not enabled. The conflict is then found by whoever merges, with no record of which side won.

192 open pull requests sit in the queue (#1040), and a stale branch that merges cleanly against an outdated base produces a conflict downstream. ADR 0007 records that a ruleset cannot require a label — only checks — so the enforceable levers are the freshness threshold, required status checks, and the merge queue.

## Decision

1. `.github/pr-guardrails/config.yml` sets `max_behind: 10` instead of `50`. `scripts/pr_guards.py` names a branch stale when `behind > max_behind`; existing behaviour is unchanged, only the threshold moves.
2. `strict_required_status_checks_policy` is set to `true` on the `main-requires-ci-green` ruleset (id `25356329`), and the merge queue is enabled on `main`. These are repository settings applied by the repository owner with `gh api`; they are not expressible from the checkout and are not attempted in this pull request.
3. `max_behind` stays at its dataclass default of `50` in `scripts/pr_guards.py`; only the committed config file and its pinned test in `tests/scripts/test_pr_guards.py` change to `10`.

## Consequences

- A stale branch (more than 10 commits behind `main`) is flagged by `PR guardrails` as stale, and the PR cannot merge cleanly until the branch is rebased or updated.
- Merges become slower by design: a contributor must keep their branch current before it can land, which reduces merge conflicts on `main`.
- The merge queue serializes merges against an up-to-date `main`, so a green run always describes the tree that will actually result.
- Rulesets live outside the checkout, so no test can read them. `tests/test_adr_index.py` checks the names the documents claim against the workflow job names; the settings themselves need `gh api` and a maintainer's eyes.
- ADR 0007's deferred "label gate" check remains deferred: a ruleset cannot require `ai-merge-safe`, and that stays a gate of the merge path (`scripts/pr_ai_authorize.py`), not of the ruleset.

## Alternatives considered

- **Leave `max_behind` at 50.** Rejected: a branch 50 commits behind `main` is almost certainly stale, and a warning-only gate lets it merge anyway.
- **Require up-to-date branches without the merge queue.** Rejected: without the queue, a PR can pass `CI green` against `main` at time T and still conflict when merged at T+1 after another PR lands. The queue makes the green run describe the tree that results.
- **Require `ai-merge-safe` in the ruleset.** Rejected: ADR 0007 established that a ruleset cannot require a label; only checks, reviews, and push rules are expressible.
