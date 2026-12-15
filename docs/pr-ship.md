# PR Ship (auto-merge train for non-high-risk PRs)

The [PR Ship workflow](../.github/workflows/pr-ship.yml) and
`scripts/pr_ship.py` run a straightforward serial merge train so every
**non-high-risk** PR targeting `main` automatically advances onto `main` and
squash-merges once CI is green, without human involvement.

**High-risk criteria (held for human review, labeled `ship:high-risk`, never auto-merged):**

| Signal | Trigger |
|--------|---------|
| Critical path touched | `.github/workflows/`, `.github/actions/`, `.ci/`, `infra/`, `auth/`, `migrations/`, `billing/`, `CONSTITUTION.md`, `VISION.md`, `wrangler.jsonc` |
| Protected file deleted/renamed | Any entry in `.ci/protected-files.txt` |
| Supply-chain / dependency change | Any manifest or lockfile (`pyproject.toml`, `uv.lock`, `package.json`, `package-lock.json`, `Cargo.toml`, `Cargo.lock`, etc.) |
| XL diff | `size/XL` (≥ 2000 lines changed) |
| Explicit hold or high-risk label | `do-not-merge`, `needs human review`, `Needs Human`, `deep dive`, `danger zone`, `breaking change`, `needs deep dive`, `telemetry invalid` |

Risk is computed directly from the PR diff and metadata rather than trusting
advisory labels that external bots may strip. Every non-high-risk PR with zero
unresolved review threads, no `CHANGES_REQUESTED`, no merge conflicts, and a
green `main` branch is handled serially:

1. If `CLEAN` and its head commit passes `compute_ci_state()` (`CI green` +
   `PR guardrails` green, no non-advisory Actions failures), PR Ship
   squash-merges it with `--match-head-commit` (leaving branch deletion to the
   repository's `delete_branch_on_merge` setting so merge-queue submissions are
   never rejected).
2. Otherwise, when no up-to-date eligible PR is currently running CI, PR Ship
   advances the single best `BEHIND` mergeable PR onto `main` via GitHub's
   `update-branch` API (using the repository's GitHub App token so CI runs
   automatically).
3. If `main` is red, the circuit breaker pauses merges and branch updates and
   disarms any armed auto-merge requests until `main` is green again.

```bash
python3 scripts/pr_ship.py --live --format markdown        # dry-run against open PRs
python3 scripts/pr_ship.py --plan queue.json               # offline train planning
```
