# Round 111 — Duplicate vision objectives triple-count as unfunded (and duplicate in resolution errors)

## The flaw

`objectives_from_v2mom` (`traceability.py:146-156`) emits one `Objective`
per stored string, including duplicates that normalize to the same key.
`V2MOM.methods`/`measures` are plain `list[str]` with no dedupe
validator (`models.py:1035-1043`), so a vision entered with the same
method twice — exact repeats, or case/whitespace variants that
`normalize_objective` folds to one key — yields duplicate objectives.

Verified first-hand on `origin/main`:

```
V2MOM(methods=['Ship x', 'ship x', 'Ship x'])
objectives_from_v2mom -> 3 entries, all key b11ff54584f8…
compute_traceability_report(v, []).unfunded -> same objective ×3
counts -> {'unfunded': 3, ...}
```

Consequences: the traceability report's unfunded count and summary line
("3 objective(s) have no outcome behind them") triple-count one missing
objective; `_resolve_objective`'s "Current methods:" refusal lists the
same text repeatedly. The drift side of the same report already dedupes
by signature (`seen_drift`, lines 197-213) — the objective side never
got the same treatment.

## Root cause

Identity of an objective is its normalized key (`objective_key`), but
enumeration treated the stored list as the identity set. Duplicates are
representational noise (re-entry, case-casing, import artifacts) that
identity-level consumers must collapse; only the drift loop remembered
to dedupe, by key, because it had to.

## Decision

Dedupe by key at enumeration, first occurrence wins:

- `objectives_from_v2mom` tracks seen keys and skips repeats, preserving
  stored order and the first occurrence's original text.
- Case/whitespace variants collapse with their canonical twin (key
  equality is the existing normalization contract).
- Stored `V2MOM` rows are untouched (read-side canonicalization, like
  Round 103's funnel bounds: the log keeps its history, the view is honest).

## Non-goals

- No write-side dedupe in `V2MOM` model validation (stored vision text
  stays as entered; fixing the view protects every existing store).
- No change to drift/orphan computation or resolution exactness.

## Reuse

- `objective_key` as the identity (already the funded/drift key).
- The `seen_drift` dedupe idiom in the same function.
- Screened rounds 1–110 by diff: traceability objectives enumeration
  untouched (Round 97 guarded link *shape* in services; objective
  identity dedupe is a distinct site in `traceability.py`).
