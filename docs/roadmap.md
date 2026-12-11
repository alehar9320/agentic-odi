---
title: Roadmap
blurb: Where to see what shipped, what is in review, and what is queued.
nav_group: Operate
nav_order: 4
slug: roadmap
---

# Roadmap

This page used to keep its own lists — what has shipped, what is in flight, and
what is queued. Each was a copy of a fact that GitHub or release-please already
owns, and a copy drifts. The copies are gone; the pointers stay.

What has shipped is in [`CHANGELOG.md`](../CHANGELOG.md) and the
[releases page](https://github.com/alehar9320/agentic-odi/releases). An entry is
only real when the pull request that built it is merged, and those two are where
the proof lives.

What is in flight is the
[open pull-request list](https://github.com/alehar9320/agentic-odi/pulls).

What is queued is the
[`ready-for-dev` issue filter](https://github.com/alehar9320/agentic-odi/issues?q=is%3Aopen+is%3Aissue+label%3Aready-for-dev).

No capability pull request has to touch a roadmap file to land.

- [ ] **A study, and the waves inside it** — a named pass over a job with a unique wave per `(job, name)`; outcomes scope to a study of their own job, and legacy rows keep belonging to no study (this change).
- [ ] **A cold open under a second** — a deterministic 1,500-outcome study corpus, per-segment measurement, an incremental event replay instead of a full rescan, and a deferred landscape render; before/after recorded in `docs/development.md` (this change).
- [ ] **Themes: a named tree over outcomes** — a two-level theme entity, workspace-wide or job-scoped, with memberships that survive deletion (this change).
- [ ] **The database checks itself on boot and closes cleanly** — a bounded `PRAGMA quick_check` at open, a `store_corrupt` failure page that names the file and the last backup and never touches the damaged file, a WAL checkpoint on idle and on clean shutdown, and a SIGTERM stop that leaves no `-wal` behind ([#598](https://github.com/alehar9320/agentic-odi/issues/598), part of [#348](https://github.com/alehar9320/agentic-odi/issues/348)).
- [ ] **Agents reuse before they write** — the cost-ordered ladder and its bounds in `docs/architecture/reuse.md`, the behaviour skill in `.agents/skills/reuse-first/`, the Studio vendor ledger that `docs/architecture/vendor.md` promised but never had, and an advisory `Reuses:` check in `scripts/pr_guards.py body-truth`. The eight duplicates the audit named stay open as ordinary refactoring, one pull request each ([PR #602](https://github.com/alehar9320/agentic-odi/pull/602)).
- [ ] **The landing page points at the sample** — the site's primary call to action opens a committed, read-only sample workspace generated from a fixture, labelled a sample on every row and rendering with no network ([PR #469](https://github.com/alehar9320/agentic-odi/pull/469)).
- [ ] **Rate-limit the ingest sink** — a token bucket sheds a high-volume batch instead of exhausting memory ([PR #298](https://github.com/alehar9320/agentic-odi/pull/298)).
- [ ] **Job validation at the model level** — name and description constraints live in `packages/core` ([PR #296](https://github.com/alehar9320/agentic-odi/pull/296)).
- [ ] **MCP connection limits** — timeout and pool settings so a hanging connection is bounded ([PR #294](https://github.com/alehar9320/agentic-odi/pull/294)).
- [ ] **Shared HTTP client for connectors** — configurable connection pools for ingest ([PR #292](https://github.com/alehar9320/agentic-odi/pull/292)).
- [ ] **Merge candidate evidence into one outcome** — the review step for duplicate candidates ([PR #291](https://github.com/alehar9320/agentic-odi/pull/291)).
- [ ] **`odi connectors health`** — every registered connector's health in one table ([PR #289](https://github.com/alehar9320/agentic-odi/pull/289)).
- [ ] **MCP `/health` store probe** — the server reports whether its SQLite store is reachable ([PR #286](https://github.com/alehar9320/agentic-odi/pull/286)).
- [ ] **Durable sessions and a real memory** — the conversation survives a reload ([PR #285](https://github.com/alehar9320/agentic-odi/pull/285)).
- [ ] **Accept or reject a candidate without losing evidence** — the review half of candidate extraction ([PR #284](https://github.com/alehar9320/agentic-odi/pull/284)).
- [ ] **Outcome-based segments and the strategy they imply** — the scored outcomes group into segments, and the recorded path names the ones it beat ([PR #367](https://github.com/alehar9320/agentic-odi/pull/367)).
- [ ] **A vendor tree that cannot rot into app code** — copied markup lives in `src/vendor`, with lint and a resolving test on its imports ([PR #417](https://github.com/alehar9320/agentic-odi/pull/417)).
- [ ] **Tailwind scoped to the copied components** — v4 styles `src/vendor` alone, the product keeps its own stylesheet ([PR #422](https://github.com/alehar9320/agentic-odi/pull/422)).
- [ ] **Evidence becomes outcome proposals** — a stored record is mined into a scored, approvable desired outcome, and only a human approval writes it ([PR #438](https://github.com/alehar9320/agentic-odi/pull/438)).
- [ ] **Evidence from a file at the terminal** — `evidence add --file` reads text (or stdin) on the Studio's attachment cap ([PR #415](https://github.com/alehar9320/agentic-odi/pull/415)).
- [ ] **A traceability report: orphans, unfunded, drift** — an outcome names the V2MOM method or measure it advances, the link is refused if the target does not exist, and a read-only report names the orphans, the unfunded objectives, and the links the vision dropped (issue [#591](https://github.com/alehar9320/agentic-odi/issues/591)).
- [ ] **Every conversation in one list, with its turn count** — `GET /api/conversations` returns each stored conversation newest-first with its turns, so the Studio can show a switcher ([PR #451](https://github.com/alehar9320/agentic-odi/pull/451)).

## Next

The open issues this milestone still has to answer, grouped by what they change.

### Evidence becomes outcomes

- [ ] **Evidence must become outcomes** — the mapping that turns a quote into a scored opportunity ([#80](https://github.com/alehar9320/agentic-odi/issues/80)).
- [ ] **Outcome-based segments and the strategy they imply** — the missing half of ODI ([#85](https://github.com/alehar9320/agentic-odi/issues/85)).

### Agents that actually run

- [ ] **Background agents must actually run** — real triggers, real failures, and a morning briefing ([#95](https://github.com/alehar9320/agentic-odi/issues/95)).
- [ ] **The local model must be real** — an honest routing tier with a true availability probe ([#94](https://github.com/alehar9320/agentic-odi/issues/94)).

### Consent, access, and release integrity

- [ ] **The agent must ask before it acts** — consent, escalation, and an audit trail ([#82](https://github.com/alehar9320/agentic-odi/issues/82)).
- [ ] **The Studio has no front door** — auth, CSP, and secret handling ([#90](https://github.com/alehar9320/agentic-odi/issues/90)).
- [ ] **A release must be verifiable** — version sync, a signed updater manifest, and the updater in CI ([#89](https://github.com/alehar9320/agentic-odi/issues/89)).
- [ ] **Hold the line** — a coverage floor that fails the build ([#88](https://github.com/alehar9320/agentic-odi/issues/88)).

### Reach and accessibility

- [ ] **The Studio must fit in a pocket** — a real mobile shell with offline capture ([#93](https://github.com/alehar9320/agentic-odi/issues/93)).
- [ ] **Usable without a mouse** — accessibility on the surfaces that actually ship ([#92](https://github.com/alehar9320/agentic-odi/issues/92)).

### The docs stay true

- [ ] **The docs must be the truth** — README, architecture, and a roadmap that tracks reality (this change).
If a capability you care about is missing from all three, it is not queued —
[open an issue](https://github.com/alehar9320/agentic-odi/issues/new) and say so.
