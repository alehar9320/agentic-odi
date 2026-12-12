# Round 90 — `add_thesis` fabricates clamped values from NaN and crashes raw on NaN opportunity score

## The flaw

`StudioMemory.add_thesis` (`memory.py:1075-1077`) sanitizes its numeric
inputs with clamps only:

```python
importance=max(1.0, min(10.0, float(importance))),
satisfaction=max(1.0, min(10.0, float(satisfaction))),
opportunity_score=float(opportunity_score),
```

Verified first-hand on `origin/main`:

- `importance=NaN` → stored **10.0** (max-importance fabrication:
  `min(10.0, NaN)` is `10.0` because every NaN comparison is False, then
  `max(1.0, 10.0)` wins). Same for satisfaction NaN → 10.0.
- `opportunity_score=NaN` → uncaught `sqlite3.IntegrityError: NOT NULL
  constraint failed: theses.opportunity_score` (sqlite binds NaN as NULL),
  escaping the store's `MemoryError` contract entirely — a raw storage
  exception crosses the API boundary instead of a domain validation error.
- ±Infinity clamp to the same fabricated extremes silently.

The router caller passes recomputed scores from a validated outcome, so
HTTP reachability today is narrow — but `add_thesis` is the store's
public write API (tests, migrations, future callers), and its contract
must not fabricate data or leak sqlite internals on non-finite input.
The observations path in the same module already validates numerically
(`_validate_confidence` raises `MemoryError`); theses never got the
equivalent guard.

## Root cause

Clamp-only sanitization assumes finite input. Python's `min`/`max` with
NaN return the non-NaN operand (comparisons are False), so NaN masquerades
as the clamp bound; and the one unclamped field passes NaN straight to
sqlite, which stores it as NULL and violates NOT NULL.

## Decision

Validate finiteness at the `add_thesis` boundary, keep finite clamping:

- Convert importance/satisfaction/opportunity to float; if any is
  non-finite (NaN or ±Infinity), raise `MemoryError` naming the problem
  — before constructing/inserting anything.
- Finite out-of-range importance/satisfaction keep today's clamp to
  [1, 10] (drift tolerance for recomputed scores, existing behavior).
- Opportunity score is stored as given when finite (unchanged).

## Non-goals

- No change to router caller (it already passes validated finite values;
  this is defense at the store boundary, mirroring `_validate_*`).
- No schema change (NOT NULL stays as backstop).
- Statement/rationale truncation unchanged.

## Reuse

- `_validate_confidence` precedent in the same module (finite/range
  checks raising `MemoryError`); `math.isfinite` as in Rounds 78/87.
- Existing thesis tests in `test_studio_memory.py` extended.
- Screened rounds 1–89 by diff: R80/R84/R89 touched observations/turns
  in this file — `add_thesis` numerics untouched.
