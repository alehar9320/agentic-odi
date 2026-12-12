# 0012 — Require current branches and queue merges

- **Status:** accepted
- **Date:** 2026-12-05

## Context

The `main-requires-ci-green` ruleset (id `25356329`) targets `~DEFAULT_BRANCH` with `enforcement: active` and `current_user_can_bypass: never`. It requires two status checks: `CI green` and `PR guardrails`. The `strict_required_status_checks_policy` is `false`, and the merge queue is not enabled.

The pull-request guardrails configuration (`.github/pr-guardrails/config.yml`) sets `max_behind: 50`. `scripts/pr_guards.py` reads this threshold and `check_freshness` returns a warning when a branch is more than `max_behind` commits behind `main` — it never fails the build. With `max_behind: 50`, a branch up to 50 commits stale is only warned about, and the ruleset does not require the branch to be up to date before merging. At the time of writing there are 192 open pull requests, many of which target an outdated `main`.

The ruleset cannot require a label; ADR 0007 records that `ai-merge-safe` is a gate of the merge path (`scripts/pr_ai_authorize.py`), not of the ruleset.

## Decision

1. The guardrail threshold is tightened: `.github/pr-guardrails/config.yml` sets `max_behind: 10`. A branch more than 10 commits behind `main` is warned by `scripts/pr_guards.py` (existing behaviour, now at a stricter threshold). The default value on `GuardConfig` remains `50`; only the committed config file changes.
2. `strict_required_status_checks_policy: true` is set on the `main-requires-ci-green` ruleset (id `25356329`). This is an owner-applied repository setting; no file in the checkout can change it.
3. The merge queue is enabled on the same ruleset. This is an owner-applied repository setting; no file in the checkout can change it.

## Consequences

- Easier: a stale branch cannot silently merge; the author must update it before the ruleset allows the merge.
- Harder: merges become slower by design. A branch that was green at push time but falls behind must be rebased or merged forward before it can land.
- Maintained: the guardrail script still only warns — it does not fail — but the ruleset now enforces the up-to-date requirement at merge time. The two layers (warning at CI time, enforcement at merge time) are now aligned.
- Known limitation: `pr-guardrails.yml` runs on GitHub's test merge commit, so the freshness count (`rev-list HEAD..origin/main` in `scripts/pr_guards.py`) reads 0 even for a stale branch — the CI warning may not bind. The ruleset's strict up-to-date policy is the enforcement point. Follow-up: fetch `refs/pull/<n>/head` in the workflow and measure that ref.
- Merge-queue prerequisite: neither `ci.yml` nor `pr-guardrails.yml` declares a `merge_group` trigger, so a queued commit receives neither `CI green` nor `PR guardrails`. Enable the queue only after both workflows run on `merge_group` (`pr-guardrails.yml` also needs its own base resolution for queued runs, since it reads `github.base_ref` and `github.event.pull_request`).

## Alternatives considered

- **Leave `max_behind` at 50.** Rejected: the measured staleness (192 open PRs, many far behind) shows the current threshold does not protect `main` from merging green-but-stale code.
- **Require up-to-date branches without the queue.** Considered: `strict_required_status_checks_policy: true` alone would require branches to be current, but without the queue concurrent merges would race and one would fail with a conflict. The queue serialises the merges that are already required to be current, so the two settings belong together.
- **Fail the build on staleness in `scripts/pr_guards.py`.** Rejected: that would turn a warning gate into a blocking gate and change the PR guardrails contract. The ruleset is the correct enforcement point for "must be current to merge".