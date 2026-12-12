# Round 47 (evidence href safety) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Stored evidence/marketplace URLs render as anchors only when they pass the shared safe-href policy (`https?://`/`mailto:` only); `javascript:`/`data:`/`vbscript:`/`file:` and other schemes render as plain text at EvidenceStream, OutcomeCard, and CustomizePage — with Markdown refactored onto the same helper, behavior unchanged.

**Architecture:** New `apps/studio/src/lib/safeHref.ts` exporting `isSafeHref` (exact Markdown regex policy); `Markdown.tsx` imports it; the three unchecked sites gate their anchors on it and fall back to plain label text.

**Tech Stack:** TypeScript/React, vitest (`EvidenceStream.test.tsx`, `OutcomeCard.test.tsx`, `CustomizePage.test.tsx`, `Markdown.test.tsx`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-047-evidence-href-safety-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–46 hunks (verified: no round branch touched these render sites; round 13 touched only `CustomizePage.test.tsx` preset-badge expectations).
- Reuse ladder: Markdown's existing SAFE/UNSAFE policy, extracted once to `lib/`; no new dependency. Provenance: in-repo policy.
- TDD: RED component tests watched failing first (anchor with `javascript:` href rendered).
- Sandbox `node_modules` stale for full typecheck; single-file vitest is the evidence (CI fresh-installs). A gitignored `@mlc-ai/web-llm` stub may exist locally from round 34 — never commit stubs.

## Review Focus

- `javascript:alert(1)` evidence URL: no anchor at EvidenceStream/OutcomeCard; label text still visible; https URL still links (existing pin green).
- Marketplace `docs: "javascript:…"` → no anchor, "Docs" text remains.
- Markdown unsafe-link behavior58 unchanged (existing pin green) after refactor.
- Stored `resource://` evidence still ingests/renders text (no anchor) without breaking.

---

### Task 1: RED tests (three component suites)

**Files:**
- Modify: `apps/studio/src/components/canvas/EvidenceStream.test.tsx`, `apps/studio/src/components/canvas/OutcomeCard.test.tsx`, `apps/studio/src/components/customize/CustomizePage.test.tsx`

**Interfaces:**
- Consumes: existing render helpers/fixtures in each suite.
- Produces: failing pins for unsafe-scheme non-anchor rendering.

- [ ] **Step 1: Write the failing tests**

EvidenceStream (mirroring the existing https-link test):
```tsx
renderWith([{ ...evidence[0], url: "javascript:alert(1)" }]);
expect(screen.queryByRole("link", { name: /Open in/ })).toBeNull();
expect(screen.getByText(/Open in/)).toBeTruthy();
```
OutcomeCard: outcome with linked evidence carrying a `javascript:` URL →
no `Source ↗` anchor. CustomizePage: listing with
`docs: "javascript:alert(1)"` → no `Docs` anchor.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/studio && npx vitest run src/components/canvas/EvidenceStream.test.tsx src/components/canvas/OutcomeCard.test.tsx src/components/customize/CustomizePage.test.tsx`
Expected: FAIL — anchors render with the unsafe href.

- [ ] **Step 3: Implement shared helper + three sites + Markdown refactor**

`lib/safeHref.ts`: `isSafeHref`. `Markdown.tsx`: import it (drop local
regexes). `EvidenceStream.tsx`/`OutcomeCard.tsx`/`CustomizePage.tsx`:
gate anchors on `isSafeHref`, render plain label text otherwise.

- [ ] **Step 4: Run tests to verify they pass**

Run: the three suites above plus `src/components/chat/Markdown.test.tsx`.
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/studio/src/lib/safeHref.ts apps/studio/src/components/chat/Markdown.tsx apps/studio/src/components/canvas/EvidenceStream.tsx apps/studio/src/components/canvas/OutcomeCard.tsx apps/studio/src/components/customize/CustomizePage.tsx apps/studio/src/components/canvas/EvidenceStream.test.tsx apps/studio/src/components/canvas/OutcomeCard.test.tsx apps/studio/src/components/customize/CustomizePage.test.tsx
git commit -m "fix(studio): stored evidence and docs links only render as anchors when safe"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: targeted vitest (above); `uv run python scripts/verify.py --changed`,
then `--default` (clear `.mypy_cache` first if spurious errors appear;
report actual Studio typecheck outcome in this sandbox honestly).

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-047`; check `body-truth`;
update the draft PR from the plan commit.
