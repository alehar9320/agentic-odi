# Architecture Decision Records

Short, dated records of the decisions that shape Agentic ODI: what we chose,
what we gave up, and what would make us revisit it.

An ADR is written once and is not edited afterwards. If a decision changes,
write a new ADR that supersedes the old one and link them. The point is to
record the reasoning at the time, not to keep a single current story.

## Format

Every ADR uses the same sections:

- **Status** — `proposed`, `accepted`, `superseded by ADR-NNNN`, or `deprecated`.
- **Date** — when the decision was made.
- **Context** — the forces in play: constraints, prior art, what hurt.
- **Decision** — what we do, in the present tense.
- **Consequences** — what becomes easier, what becomes harder, and what we now
  have to maintain.
- **Alternatives considered** — the options that lost and why.

Keep an ADR to one page. If it needs more, the decision is probably two
decisions.

## Index

| ADR | Title | Status |
|---|---|---|
| [0001](0001-mcp-http-transport.md) | Drive MCP over HTTP instead of stdio | accepted |
| [0002](0002-package-diagram-as-contract.md) | Treat the package diagram as a dependency contract | accepted |
| [0003](0003-consent-on-the-domain-path.md) | Put consent on the domain path, not the Studio's chat loop | proposed |
| [0004](0004-two-stores-one-reference.md) | Two stores stay two stores; the reference between them becomes honest | proposed |
| [0005](0005-core-layers-and-the-contract-split.md) | Name core's four layers; do not split `contract.py` out yet | accepted |
| [0006](0006-browser-first-studio-sidecar-optional.md) | Browser-first, sidecar-optional Studio | proposed |
| [0007](0007-branch-protection-enforces-checks-not-labels.md) | Branch protection enforces the checks, not the label | accepted |
| [0008](0008-dependency-advisories-are-a-gate.md) | Dependency advisories are a gate, not a report | accepted |
| [0009](0009-ai-merge-gate-reads-the-check-suite.md) | The AI merge gate reads the check suite, not the commit status | accepted |
| [0010](0010-pre-pr-gate-covers-required-ci-jobs.md) | The pre-PR gate accounts for every required CI job | accepted |
| [0011](0011-identity-seam.md) | Every local record carries a workspace and an author now | proposed |
| [0012](0012-require-current-branches-and-queue-merges.md) | Require current branches and queue merges | accepted |
| [0013](0013-ephemeral-specs-stay-out-of-git.md) | Keep ephemeral specs and plans out of git | accepted |
| [0014](0014-merge-readiness-is-computed.md) | Merge readiness is computed from the check suite, not waited for as a label | proposed |
