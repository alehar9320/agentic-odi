---
name: land-pr-queue
description: Use when the user asks to synchronously review, fix, quality-assure, and land a batch of open pull requests into main one at a time with checkpointed progress and subagent delegation.
---

# Land PR Queue (Synchronous Orchestration)

**Core principle:** Land one PR at a time—all the way to green CI and `main` (or an honest parked blocker)—and checkpoint after every PR so quota exhaustion or session restarts never lose completed work.

**REQUIRED SUB-SKILLS:** `preparing-a-pr-for-merge` (3-fact readiness), `fix-up-pr` (conflict → CI → spec order).

## When to Use vs. `draining-the-pr-queue`

| Skill | Execution | Endpoint | Use When |
|---|---|---|---|
| `draining-the-pr-queue` | Pipelined (push & defer CI) | `ready-for-merge` | Human wants a batch prepped for manual merge |
| `land-pr-queue` | **Synchronous (1 PR at a time)** | **Merged to `main`** | User authorizes autonomous QA + merge with crash-safe progress |

## Authorization Gate (Before Touching Any PR)

Confirm three things with the user first (never assume):
1. **Merge authorization:** Explicit permission to run `gh pr merge <n> --squash --delete-branch` once `CI green` + `PR guardrails` pass. Without it, stop at `ready-for-merge`.
2. **`danger zone` PRs:** Include or hold at `ready-for-merge`?
3. **Worker model tier:** Use `Model: "flash"` for narrow triage/fix subagents (recommended) or `inherit`.

## Step 1 — Audit & 3-Wave Ordering

Query the newest `N` open PRs (`gh pr list --state open --limit <N> --json number,title,isDraft,mergeable,mergeStateStatus,labels,files,statusCheckRollup`). When `main` enforces `strict_required_status_checks_policy: true`, order into three waves to bank wins early and minimize cascading rebases:

- **Wave 1 (Fast isolated wins):** 1–6 files, no overlap with other queued PRs (e.g., `safe to merge`, dep bumps, skill/doc PRs).
- **Wave 2 (CI / workflow / infra foundations):** Land before feature PRs that depend on or share workflow files.
- **Wave 3 (Overlapping feature PRs):** Order from fewest shared core files to largest/most conflicted (`DIRTY` last so it reconciles once against final `main`).

Initialize the durable ledger at `.superpowers/pr-queue/<YYYY-MM-DD>.md` before starting PR #1.

## Step 2 — Synchronous Per-PR Loop

Execute strictly one PR at a time:

1. **Triage (`research` subagent, `Model: "flash"`):** Read PR body, linked issue/spec, review comments, failing CI logs, and `origin/main` conflict preview.
2. **Rebase in a non-dot worktree:**
   - **Never** use `.worktrees/` — dot-prefixed directories break `tests/scripts/test_blind_excepts.py` (`_modules()` skips dot dirs).
   - Use `/home/antigravity/pr-worktrees/pr-<n>` (or `<repo-parent>/pr-worktrees/pr-<n>`).
   - Fetch with an explicit refspec so `--force-with-lease` never fails with `stale info`:
     ```bash
     git fetch origin '+refs/heads/<branch>:refs/remotes/origin/<branch>'
     git worktree add ../pr-worktrees/pr-<n> -B <branch> origin/<branch>
     git -C ../pr-worktrees/pr-<n> rebase origin/main
     ```
   - Lead Engineer resolves any 3-way conflicts by preserving both intents.
3. **Delegate bounded fixes (`self` subagent, `Model: "flash"`):**
   Give each worker a **Micro-Brief** naming:
   - Exact worktree path and exact files in scope.
   - Exact failing command to reproduce and exact passing command required.
   - Hard prohibitions: **never delete/skip tests, never suppress linters/types, never edit `VISION.md`/`CONSTITUTION.md`, never run `git commit`/`git push`/`gh pr merge`.**
4. **Lead QA & local verification (inside the PR worktree):**
   - `cd ../pr-worktrees/pr-<n>` so `git diff`, documentation generation, `verify.py`, and `pr_guards.py` operate on the PR branch.
   - **Commit accepted worker fixes first** (stage + commit on `<branch>`; skip on rebase-only runs): `git diff origin/main...HEAD`, `verify.py --changed`, and `pr_guards.py diff-shape` inspect committed history, so QA run on uncommitted worker changes verifies the wrong tree.
   - Run `uv run python scripts/docs_index.py --write` if any test or doc-indexed file changed, and commit any generated-file updates it makes.
   - Inspect `git diff origin/main...HEAD` against the linked spec and `CONSTITUTION.md` (honesty, no fabricated scores/data) so the reviewed diff matches the exact committed tree being pushed.
   - Run `uv run python scripts/verify.py --changed` (or `--default` for merge-review bar) and `uv run python scripts/pr_guards.py diff-shape --base-ref origin/main --branch <branch>` — now against the committed fixes.
5. **Push & watch CI reliably:**
   - Return to the primary checkout (`cd -`), then push with explicit SHA lease:
     `git -C ../pr-worktrees/pr-<n> push --force-with-lease=refs/heads/<branch>:<headRefOid> origin <branch>`
   - Do **not** rely on `gh pr checks --required --watch` (exits early when `PR guardrails` finishes before `CI green` starts). Instead:
     ```bash
     sleep 10
     RUN_ID=$(gh run list --branch <branch> --workflow ci.yml --limit 1 --json databaseId --jq '.[0].databaseId')
     gh run watch "$RUN_ID" --exit-status --interval 20
     ```
6. **Merge, clean up, & checkpoint:**
   - Confirm `CI green` and `PR guardrails` both succeeded on the pushed SHA.
   - Run `gh pr merge <n> --squash --delete-branch`, remove the worktree, `git worktree prune`, `git pull --ff-only origin main`, and update `.superpowers/pr-queue/<YYYY-MM-DD>.md` with the merged SHA.

## Circuit Breaker & No-Orchestrator Fallback

- **Circuit Breaker:** Max **2 fix-push-CI cycles** per PR. If still red due to an unresolvable product decision or external blocker, post a clear PR comment, mark it `parked` in the ledger, and move to the next PR.
- **No-Orchestrator Fallback:** If `invoke_subagent` is unavailable, execute Steps 1–6 sequentially in the current session using the same gates and ledger checkpoints.
- **Resume after restart:** Read `.superpowers/pr-queue/<YYYY-MM-DD>.md` and `git log -n 5 origin/main` before re-running any command.

## Repo-Specific Failure Playbook

| Symptom | Root Cause & Fix |
|---|---|
| `docs_index.py --check` / `test_docs_index.py` fails | New/removed test file: add leading module docstring, then run `uv run python scripts/docs_index.py --write`. |
| `PR guardrails` fails on deleted file | Intentional deletion needs `.github/pr-guardrails/deletion-allowlist.yml` entry **and** pinning in `tests/scripts/test_pr_guards.py`. |
| `storageFacts.test.ts` fails | Add new `localStorage` key to `APP_STORAGE_KEYS` in `apps/studio/src/bff/storageFacts.ts`. |
| `colors.test.ts` fails | Replace raw hex in CSS with an existing `theme.css` token (e.g., `var(--accent-contrast)`). |
| `a11y.spec.ts` / `workspace.spec.ts` times out on `rail(page)` | Desktop `LeftDrawer` defaults collapsed; seed `studio.layout.leftDrawerOpen = "true"` and `guidedTour:off` in `apps/studio/e2e/helpers.ts`. |
