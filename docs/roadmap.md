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

If a capability you care about is missing from all three, it is not queued —
[open an issue](https://github.com/alehar9320/agentic-odi/issues/new) and say so.
- [ ] **See the tree with its rollup** — `odi themes rollup`, the `get_theme_rollup` / `list_theme_rollups` tools and a `theme-tree` card answer with each branch's outcomes counted once across its children, how many of them are measured and the branch's top opportunity, and no surface invents a zero where nothing is scored ([PR #761](https://github.com/alehar9320/agentic-odi/pull/761)).
