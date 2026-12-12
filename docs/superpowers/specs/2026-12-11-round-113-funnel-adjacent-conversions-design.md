# Round 113 — `adjacent_conversions` crashes on partial summaries and launders invalid counts

## The flaw

`adjacent_conversions` (`packages/core/src/agentic_odi_core/funnel.py:285-305`)
indexes `summary[name]["counts"]` directly and coerces with bare `int(...)`.
Verified first-hand on `origin/main`:

```
adjacent_conversions({})                                   -> KeyError 'launch'
adjacent_conversions({'launch': {'counts': 3}})            -> KeyError 'first_message'
adjacent_conversions({all five: {'counts': None}})         -> TypeError (int(None))
adjacent_conversions({all five: {'counts': True}})         -> conversion 1.0 everywhere (bool laundered to 1)
adjacent_conversions({all five: {'counts': -2}})           -> conversion 1.0 everywhere (negative counts accepted)
adjacent_conversions(stats(None))                          -> correct (complete summary, zero denominator -> None)
```

`stats()` always emits a complete five-name summary, so the in-repo callers
(CLI `funnel` command, tests) never crash today. But `adjacent_conversions` is
a public function taking any `Mapping`; a partial summary — e.g. one built
from a single counter, or extended by a future caller that only tracks some
steps — dies with a bare `KeyError` that names no contract, and a corrupted
count (bool/negative from JSON round-tripping or a hand-built fixture) is
silently published as a plausible-looking conversion rate. The docstring's
own rule — "a conversion with nothing in its denominator is left blank
rather than called zero" — is exactly what a missing step should produce,
yet missing steps crash instead of yielding the blank.

Screening: Rounds 103/107 touched only `stats()` bounds in this file
(`git diff origin/main...round-103/107` checked); `adjacent_conversions` is
untouched by every prior round.

## Root cause

Direct indexing plus unconditional `int()` coercion: the function assumes the
exact shape `stats()` produces, so absence (never measured) and corruption
(present but invalid) are indistinguishable — both either crash or are
laundered into numbers, instead of absence reading as "not measured yet"
(zero denominator, blank conversion) and corruption failing loud with a
named error.

## Decision

Extract a `_count_for(summary, name)` helper used for both steps:

- Absent means unmeasured: missing step, `None` entry, or missing `counts`
  key reads as count `0` — the same answer `stats()` gives for a step that
  has not happened. A `None` summary is read as an empty summary. Conversion
  is then `None` where the denominator is `0`, per the existing rule.
- Present-but-invalid fails loud: a count that is `None`, a bool, negative,
  non-integral, or non-numeric — or a step entry that is present but not a
  mapping, or a summary that is present but not a mapping — raises
  `ValueError` naming the step
  (`funnel count for 'launch' must be a non-negative integer, got ...`).
- Integral floats (`2.0`) stay accepted as `int`, preserving today's
  behavior for JSON-number round-trips; `int` (non-bool) counts are
  unchanged. Complete summaries from `stats()` produce byte-identical rows.

## Atomic steps

1. Add failing pins to `packages/core/tests/test_funnel.py`: empty summary,
   partial summary, `None` summary, `None` counts value (missing counts key),
   bool count, negative count, non-integral float, non-numeric string counts,
   integral-float acceptance, and complete-summary regression.
2. Implement `_count_for` in `funnel.py`; route both `pairwise` lookups
   through it. No signature change.
3. Run funnel + CLI funnel tests, `ruff check`/`ruff format --check` on
   touched files.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats
   honestly if disk/typecheck cascades occur.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The fail-loud `ValueError` idiom from Round 112's `get_stream` guards and
Round 96's `percentile` fraction guard; the "absent = zero + blank
conversion" semantics already defined by `stats()` itself. No new
dependency, no new file.
