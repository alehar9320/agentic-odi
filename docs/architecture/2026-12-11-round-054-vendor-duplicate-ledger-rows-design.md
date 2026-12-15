# Round 54 — duplicate vendor-ledger rows collapse by package name, letting a GPL row hide behind an MIT duplicate

## The flaw (pre-fix behaviour)

`scripts/vendor_policy.py` `policy_errors` built its licence ledger as a
dict keyed by package:

```python
ledger = {row["Package"]: row for row in rows}
```

then checked each surviving row's licence against the SPDX allowlist.
Duplicate rows for the same package silently overwrote earlier ones —
last row won. Verified first-hand on `origin/main` (40aa5cdd9) with a
ledger naming `left-pad` twice for an alley that imports it:

- `GPL-3.0` row first, `MIT` duplicate second → `policy_errors == []`
  (the GPL licence is shadowed and never checked);
- `MIT` first, `GPL-3.0` second → licence error reported;
- single `GPL-3.0` row (control) → correctly reported.

The gate's verdict depended on row order for identical table contents —
a licence policy that can be satisfied by appending a duplicate row
under the offending one. The same collapse also hid duplicate
declared-in sections and duplicate "why" text, but the licence check is
the load-bearing consequence: the allowlist check ran only over dict
survivors.

Screened: round 45 touched this file's *import specifier detection*
(distinct site); no round touched ledger construction or duplicate
handling. The module's own docstring frames the ledger table as "the
contract" — a contract that, before this change, accepted contradictory
duplicate terms for one package.

## Root cause

A markdown table was converted to a mapping without a uniqueness
invariant. Dict comprehension was the natural way to index rows by
package, and Python's last-wins overwrite made duplicates invisible by
construction — no error, no warning, and the surviving row was whichever
appeared last in the document, an accident of editing order rather than
a policy decision. The ledger's other checks (imported-vs-ledgered set
differences, declared-section agreement) all consumed the same collapsed
dict, so duplication additionally suppresses any disagreement between
the duplicate rows' other columns.

## Why it matters

The vendor policy is a legal-compliance gate: it exists so no GPL-class
licence ships in the Studio bundle unreviewed. A duplicate row — added
carelessly in a docs edit, or deliberately to silence a failing check —
turns the gate off for that package while every test stays green: the
worst failure mode for a policy check, indistinguishable from compliance
in CI output.

## Decision

Treat a duplicated package in the dependency ledger as a policy error,
and check licences over the first occurrence deterministically:

1. In `policy_errors`, before collapsing rows into the lookup dict,
   detect packages appearing more than once in `dependency_ledger(doc)`
   rows and append one error per duplicated package
   (`"{package} appears more than once in the dependency ledger"` style,
   consistent with surrounding messages).
2. Build the lookup keeping the **first** row per package
   (`dict.setdefault` semantics), so licence/declared-in checks judge
   the first-stated terms deterministically regardless of later
   duplicates — a GPL-first table is flagged for both the duplicate
   and the licence; an MIT-first table is flagged for the duplicate
   alone. Order can no longer launder a licence.
3. No change to table parsing (`dependency_ledger` still returns rows
   in document order), allowlist contents, or any other check.

The real ledger in `docs/architecture/vendor.md` has no duplicates
(verified by the existing shipped-alley test staying green), so the
fix changes no legitimate verdicts.

## Non-goals

- No change to `_SPECIFIER` import detection (round 45), ledgered-file
  rules, or SPDX allowlist contents.
- No dedupe-merge semantics for duplicate rows (e.g. union of columns):
  duplicates are an error to fix in the document, not a state to
  interpret.
- No cross-check of ledger rows against each other beyond package
  identity (licence/declared-in contradictions across duplicates are
  subsumed by rejecting the duplicate itself).

## Reuse

- `policy_errors`' existing error-append style and message conventions
  in the same function.
- `dependency_ledger`'s row list as-is (document order preserved) —
  detection lives at the collapse site, the one place uniqueness is
  assumed.
- Existing vendor-policy pins (allowlist, ledger/imported agreement,
  shipped-alley agreement) as regression base.
- No new dependency; provenance n/a.
