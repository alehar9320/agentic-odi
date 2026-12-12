# Round 87 — `classify_opportunity` buckets non-finite scores into real segments

## The flaw

`classify_opportunity` (`evaluation.py:163-171`) branches on raw
comparisons, so non-finite scores fall into product segments:

```
None  -> unscored        (correct)
NaN   -> overserved      (all comparisons False -> fallthrough)
+inf  -> underserved     (> threshold)
-inf  -> overserved
```

Reproduced first-hand on `origin/main`. Consumers act on these buckets:
`strategy.py` selects underserved outcomes as the top opportunities
(an `inf` score surfaces as the highest-priority opportunity),
`segmentation.py` groups by segment, and `services.py` milestone
transitions compare before/after segments (NaN creates spurious
transitions). A NaN score is not "overserved" — it is not a score at
all, exactly like `None`.

Reachability: scores normally derive from validated finite inputs, but
the classifier is a public boundary accepting `float | None` from stored
rows and JSON payloads (Python `json` accepts `NaN`/`Infinity` literals);
the function must not invent a segment for values that are not numbers
in any usable sense.

## Root cause

The `None` guard was the only invalid-input check. Float comparisons
with NaN are all False, so control flow silently routes NaN to the final
`else`, and infinities pass the threshold comparisons as extremes. The
classifier trusted its input domain instead of enforcing it.

## Decision

Treat every non-finite score as unscored:

```python
if score is None or not math.isfinite(score):
    return "unscored"
```

Finite behavior (threshold, equality-at-10) unchanged and pinned by the
existing parity tests (`test_underserved_threshold_parity.py`,
`test_opportunity_ranking.py`).

## Non-goals

- No change to score computation/validation upstream (this is the
  classifier's input contract, mirroring `survey._number` finiteness).
- No change to segment consumers; they already handle `unscored`.

## Reuse

- `math.isfinite` — same finiteness discipline as `survey._number`
  (Round 78 applied it to reported cost; same principle here).
- Existing classify pins (10.0 appropriate, 10.1 underserved, 9.9
  overserved, None unscored) preserved.
- Screened rounds 1–86 by diff: Round 85 touched direction detection in
  this file (line 304) — `classify_opportunity` (line 163) untouched.
