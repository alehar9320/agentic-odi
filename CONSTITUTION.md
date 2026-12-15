# Constitution — Agentic ODI

> **Permanent Project Rules.** This document pairs our product north star ([VISION.md](VISION.md)) with non-negotiable principles and boundaries. AI agents MUST read this file before making product, scope, or architectural assumptions, and MUST NOT modify it without explicit human maintainer approval.

---

## North Star Anchor

Agentic ODI exists to evolve Outcome-Driven Innovation (ODI) into an AI-native **"Cursor for Product Managers"** — a system that turns customer evidence into ranked product decisions and agent-ready execution specs. Every feature, refactor, and agent workflow MUST serve that loop rather than generic chat or ungrounded roadmapping.

---

## Conflict-Resolution Hierarchy

When two requirements, design options, or shortcuts clash, resolve the conflict in this strict order (higher wins):

1. **Evidence integrity & user trust** — truthfulness, provenance, explicit consent, and security.
2. **ODI methodology rigor** — Job-to-be-Done, desired outcomes, and opportunity scoring before solutions.
3. **Open, local-first interoperability** — no lock-in; portable data and open agent protocols.
4. **Architectural clarity & reuse** — single source of truth, reuse before writing, clean boundaries.
5. **Delivery speed or convenience** — never sacrifice 1–4 to ship faster.

---

## Non-Negotiable Rules

### 1. Evidence & Honesty
- Features and agent replies MUST trace claims, scores, and briefs to recorded evidence, or explicitly label them as estimates, hypotheses, samples, or missing gaps.
- Code and agents MUST NOT fabricate customer quotes, invent placeholder scores, or allow unmeasured estimates to outrank measured outcomes.
- Unimplemented or blocked pipeline stages MUST report their gap honestly and MUST NOT return plausible-looking fake data.

### 2. ODI Domain Fidelity
- Discovery workflows MUST anchor on a defined Job-to-be-Done and measurable Desired Outcomes before proposing features, UI changes, or solutions.
- Outcome statements MUST remain measurable customer metrics, never disguised feature requests.
- Market segmentation MUST be outcome-based and MUST NOT fall back to demographic assumptions.

### 3. Human Agency, Consent & Security
- AI agents MUST propose, synthesize, and structure work; humans MUST remain the decision-makers for bets and mutating writes.
- Acting/mutating tools MUST remain gated behind explicit user consent; read-only exploration MUST stay frictionless.
- Credentials, API keys, and tokens MUST NOT be committed to the repository, exposed in browser state, or leaked in logs and error messages.

### 4. Architecture & Single Source of Truth
- Every fact (contracts, tool surfaces, doc indexes, dependency boundaries) MUST have one authoritative source of truth; agents MUST NOT hand-edit generated registers or duplicate domain state.
- New product capabilities MUST remain accessible to autonomous agents through the core/MCP contract rather than locked inside a UI-only path.
- Before adding a new helper, component, or dependency, contributors and agents MUST check existing repo capabilities first and justify any new addition.

### 5. Governance & Permanence
- `VISION.md` and `CONSTITUTION.md` are stable project-level documents; agents MUST NOT rewrite them during routine feature work.
- Feature-level intent belongs in GitHub issues, pull request descriptions, and ADRs (`docs/architecture/adr/`), never as committed working specs/plans or ad-hoc edits to the project constitution. Ephemeral working specs and plans stay local and untracked under `.superpowers/`.
