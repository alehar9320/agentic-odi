# 0013 — Keep ephemeral specs and plans out of git

- **Status:** accepted
- **Date:** 2026-12-12

## Context

Upstream Superpowers (`obra/superpowers`), loaded via vendored `.agents/skills/` as well as OpenCode and Pi plugins, writes brainstorming designs to `docs/superpowers/specs/*` and step-by-step implementation plans to `docs/superpowers/plans/*` and commits them onto feature branches.

In practice those files polluted pull requests with 60 to 18,000 lines of planning prose per PR, inflated `changed_files` and `net_lines` metrics in `scripts/pr_guards.py`, triggered automated review comments, and immediately diverged from what actually shipped. Because Agentic ODI operates in **Tier 1 (Spec-First)** mode — where source code, tests, and commit/PR history are the primary traceability of decisions rather than specs regenerated into code — committing working plans created write-only markdown debt on `main`.

## Decision

1. **Ephemeral working specs and plans stay local and untracked.** Agents write working designs to `.superpowers/specs/*` and working plans to `.superpowers/plans/*` (already gitignored). `.gitignore` also ignores `docs/superpowers/{specs,plans}/*` so upstream harness defaults cannot accidentally stage them. `docs/superpowers/freebuff-setup.md` remains tracked as an operational guide.
2. **Hard CI enforcement.** `scripts/pr_guards.py` (`check_ephemeral_artifacts` inside `diff-shape`) fails any pull request that adds files under `docs/superpowers/{specs,plans}/*` or `.superpowers/*`, catching `git add -f` and unpatched harness defaults.
3. **Layered context retention without PR pollution:**
   - *Primary truth:* source code, tests, docstrings, and commit messages.
   - *Change-level rationale:* GitHub issues and PR descriptions (optionally with a collapsible `<details>` section for non-trivial design context).
   - *Lasting architectural decisions:* one-page ADRs under `docs/architecture/adr/` and living docs under `docs/architecture/`.
   - *Out-of-band session memory:* agent session checkpoints stay off `main` (e.g. `.entire/settings.json` git-refs checkpoints, or local/out-of-band tooling such as Entire Brain) rather than committed markdown memory banks.
4. **Historical cleanup.** The 80 historical spec/plan files under `docs/superpowers/{specs,plans}/` are purged; the one actively referenced review (`2026-10-31-architecture-critique-design.md`) moves to `docs/architecture/architecture-critique-2026-10-31.md`. `AGENTS.md` and `CONSTITUTION.md` are updated to override upstream Superpowers defaults across all harnesses.

## Consequences

- Easier: PR diffs contain only code, tests, and living documentation; reviewers and automated review tools see real signal; agents no longer accumulate stale planning markdown on `main`.
- Harder: if an agent or human wants to share a detailed design before coding, it must go into a GitHub issue or PR description rather than a committed file in `docs/superpowers/`.
- Maintained: `scripts/pr_guards.py` enforces the boundary deterministically; `AGENTS.md` overrides vendored skill instructions so `npx skills update` cannot silently re-enable spec commits.

## Alternatives considered

- **Mark `docs/superpowers/**` as `linguist-generated=true` in `.gitattributes`.** Rejected: collapses the diff in GitHub's UI, but files still bloat the repository, show up in `Files changed` and `git grep`, and rot after merge.
- **Commit specs during development and delete before merge.** Rejected: fragile, creates noisy commit history, and fights the deletion gate in `scripts/pr_guards.py`.
- **Add a committed project-brain / memory-bank markdown directory in `main`.** Rejected: reproduces the same PR diff pollution, parallel-PR merge conflicts, and unverified doc drift; curated invariants already live in `VISION.md`, `CONSTITUTION.md`, `AGENTS.md`, and `docs/architecture/`, while episodic session memory belongs out-of-band.
- **Freeze existing files and only block new ones.** Rejected: leaves 18,000 lines of stale planning markdown in the tree and search results when the one still-referenced document (`architecture-critique-2026-10-31.md`) can cleanly live under `docs/architecture/`.
