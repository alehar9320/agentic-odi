# Round 54 (vendor duplicate ledger rows) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:running-strong (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** A package appearing more than once in the vendor dependency ledger is a policy error, and licence/declared-in checks judge the first row for each package — a GPL row can no longer hide behind a later MIT duplicate (or vice versa pass silently).

**Architecture:** In `policy_errors` (`scripts/vendor_policy.py`): detect duplicate `Package` values over `dependency_ledger` rows (one error per duplicated package), build the lookup dict with first-wins `setdefault` semantics. No parser changes.

**Tech Stack:** Python 3.10+, pytest (`tests/scripts/test_vendor_policy.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-054-vendor-duplicate-ledger-rows-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–53 hunks (round 45 touched this file's `_SPECIFIER` import detection — a different site; verified by diff scan).
- Reuse ladder: existing error-append style in `policy_errors`; document-order rows from `dependency_ledger`. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (GPL-first duplicate passes with `[]`).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- GPL-first + MIT duplicate: errors name both the duplicate and the GPL licence.
- MIT-first + GPL duplicate: duplicate error (licence judged on first/MIT row — no licence error required, duplicate alone fails).
- Identical duplicate rows: duplicate error (uniqueness is the contract, contents irrelevant).
- Real shipped ledger: no duplicates → existing shipped-alley pin stays green.

---

### Task 1: RED tests in `test_vendor_policy.py`

**Files:**
- Modify: `tests/scripts/test_vendor_policy.py` (near existing ledger/policy pins)

**Interfaces:**
- Consumes: `policy_errors` with synthetic lock/sources/doc/package_json (follow existing test helpers).
- Produces: failing pins for duplicate-row laundering.

- [ ] **Step 1: Write the failing tests**

```python
def _ledger_doc(rows):  # or inline, following existing helpers
    body = "\n".join(f"| {p} | {lic} | dependencies | why |" for p, lic in rows)
    return ("# Vendor\n\n## The dependencies the alley needs\n\n"
            "| Package | Licence | Declared in | Why the alley needs it |\n"
            "| --- | --- | --- | --- |\n" + body + "\n")

def test_duplicate_ledger_row_cannot_hide_a_gpl_licence():
    errors = policy_errors(LOCK, SOURCES, _ledger_doc([("left-pad","GPL-3.0"),("left-pad","MIT")]), PKG)
    assert any("left-pad" in e and "more than once" in e for e in errors)
    assert any("GPL-3.0" in e for e in errors)

def test_duplicate_ledger_rows_are_an_error_even_when_identical():
    errors = policy_errors(LOCK, SOURCES, _ledger_doc([("left-pad","MIT"),("left-pad","MIT")]), PKG)
    assert any("more than once" in e for e in errors)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/scripts/test_vendor_policy.py -q`
Expected: FAIL — GPL-first duplicate yields `[]`; identical duplicates yield `[]`.

- [ ] **Step 3: Implement duplicate detection + first-wins lookup**

`vendor_policy.py` `policy_errors`: after `rows = dependency_ledger(doc)`,
count packages; append one duplicate error per repeated package; build
`ledger` via first-wins setdefault loop instead of dict comprehension.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest tests/scripts/test_vendor_policy.py -q`
Expected: PASS (shipped-alley pin included).

- [ ] **Step 5: Commit**

```bash
git add scripts/vendor_policy.py tests/scripts/test_vendor_policy.py
git commit -m "fix(scripts): duplicate vendor ledger rows are a policy error, licences judged first-row"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-054`; check `body-truth`;
update the draft PR from the plan commit.
