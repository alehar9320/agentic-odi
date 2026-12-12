# Round 44 (CSV formula injection) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `csvField` prefixes formula-leading cells (`=`, `+`, `-`, `@`, tab, CR) with `'` before RFC 4180 quoting, so exported `records.csv` cells are never evaluated as spreadsheet formulas; all other output byte-identical.

**Architecture:** One guard at the top of `csvField` in `apps/studio/src/lib/records.ts`; quoting logic unchanged and applied to the guarded cell.

**Tech Stack:** TypeScript, vitest (`apps/studio/src/lib/records.test.ts`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-044-csv-formula-injection-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–43 hunks (verified: no round branch touched `records.ts`).
- Reuse ladder: OWASP leading-character rule at the existing single serializer choke point. No new dependency. Provenance: OWASP guidance.
- TDD: RED tests watched failing first (formula cells pass through verbatim).
- Sandbox `node_modules` stale for full typecheck; single-file vitest is the evidence (CI fresh-installs). A gitignored `@mlc-ai/web-llm` stub may exist locally — never commit stubs.

## Review Focus

- `=cmd|…`, `+evil`, `-2+3`, `@SUM(…)`, tab-led cells export with a leading `'` and are not quoted-as-formula (quoted only if RFC chars present, apostrophe inside quotes).
- Plain values, ids, numeric labels, short-row padding unchanged (existing pins green).
- Stored record text and lens rendering untouched (export-boundary only).

---

### Task 1: RED tests in `records.test.ts`

**Files:**
- Modify: `apps/studio/src/lib/records.test.ts` (inside `describe("toCsv")`, using existing `shortRow` helper)

**Interfaces:**
- Consumes: `toCsv([shortRow([...])])`.
- Produces: failing pins for formula-leading neutralization.

- [ ] **Step 1: Write the failing tests**

```ts
it("neutralizes spreadsheet formula cells with a leading apostrophe", () => {
  const csv = toCsv([shortRow(["=cmd|'/C calc'!A0", "+evil", "-2+3", "@SUM(1+1)", "\t=tab"])]);
  expect(csv.split("\r\n")[2]).toBe("' =cmd|'/C calc'!A0".replace(" ", "") + ",'+evil,'-2+3,'@SUM(1+1),'\t=tab");
});
```
(Adjust exact expected string to the guarded serialization: apostrophe prefix applied before quoting; cells without `",\r\n` stay unquoted.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `cd apps/studio && npx vitest run src/lib/records.test.ts`
Expected: FAIL — formula cells emitted verbatim.

- [ ] **Step 3: Implement the guard**

`records.ts` `csvField`: prefix `'` when `/^[=+\-@\t\r]/` matches, then
existing RFC quoting on the guarded cell. Update the function's doc
comment to name both contracts (RFC 4180 + formula neutralization).

- [ ] **Step 4: Run tests to verify they pass**

Run: `cd apps/studio && npx vitest run src/lib/records.test.ts src/components/records/RecordsPanel.test.tsx`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/studio/src/lib/records.ts apps/studio/src/lib/records.test.ts
git commit -m "fix(studio): neutralize spreadsheet formulas in CSV exports"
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
--head-ref origin/opencode/2026-12-11-round-044`; check `body-truth`;
update the draft PR from the plan commit.
