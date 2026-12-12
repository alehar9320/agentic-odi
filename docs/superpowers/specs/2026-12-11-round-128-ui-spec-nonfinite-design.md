# Round 128 — `UiCatalog.validate` crashes on NaN/Infinity integer props and passes NaN through required number bounds

## The flaw

`_validate_value`'s number/integer branch
(`apps/studio-api/.../studio/ui_spec.py:209-220`) admits any non-bool
`int`/`float` via `_is_number` (lines 34-35), including NaN and ±Infinity,
then:

- for `integer`, evaluates `float(value) != int(value)` — `int(inf)` raises
  `OverflowError`, `int(nan)` raises `ValueError`, both escaping
  `validate()` entirely;
- for `number` bounds, compares `value < minimum` / `value > maximum` —
  every comparison with NaN is False, so a required NaN score passes
  validation and reaches the renderer.

Verified first-hand on `origin/main`:

```
required number v=NaN (minimum 0, maximum 10) -> validate() returns None   (passes!)
integer n=+inf                                 -> OverflowError: cannot convert float infinity to integer
integer n=NaN                                  -> ValueError: cannot convert float NaN to integer
number v=+inf with maximum 10                  -> "must be at most 10"        (bounds catch +inf only)
```

`validate()`'s contract (module docstring, lines 8-10) is "return a problem
string or `None`" so the chat loop can feed the error back to the model for
same-turn correction. A crash escapes to the stream handler and kills the
whole turn as an internal failure — the opposite of the designed recovery
path. A NaN that slips through renders as a blank/broken score instead of a
correction prompt. Non-finite values are not exotic here: they arrive from
model-authored JSON-adjacent tool arguments, where `NaN`/`Infinity` literals
are producible by construction mistakes.

Screening: `ui_spec.py` is touched by zero of 127 prior round branches
(diff-screened). No prior round changed number validation.

## Root cause

Finiteness is never checked. `_is_number` encodes only the type half of
"number" (int/float, not bool); the integer check then assumes `int(value)`
is total (it is not, for non-finite floats — nor for huge ints via the
`float(value)` conversion), and the bounds checks assume comparisons are
decisive (they are not, for NaN).

## Decision

Reject non-finite numbers at the number-branch seam, before the integer and
bounds checks — one place, covering required/optional/array/object nesting
alike (all recurse through `_validate_value`):

- After the `_is_number` gate: `isinstance(value, float) and not
  math.isfinite(value)` → `` `{path}` must be a finite number ``.
- Integer check without `float()` conversion: integer-typed values are
  integers by construction; float values must satisfy `value.is_integer()`
  (safe once finiteness is established, and immune to huge-int overflow).
- Bounds checks unchanged (decisive once non-finite values are excluded).

Optional-prop tolerance is unchanged: a problem on a non-required prop is
still suppressed by `_validate_props` (pinned policy), but it can no longer
crash on the way there.

## Atomic steps

1. RED pins in `apps/studio-api/tests/test_studio_ui_spec.py`: required
   NaN score → finite-number problem; required integer ±Inf/NaN → finite
   problem, no crash; optional integer Inf → no crash (tolerated `None`);
   finite regressions (integral float accepted as integer, fractional
   rejected, bounds still enforced). Confirm NaN-passes/crash first.
2. GREEN in `ui_spec.py`: finite guard + conversion-free integer check in
   the number/integer branch (add `import math`).
3. Run ui_spec suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The branch's existing problem-string contract and the module's optional-prop
tolerance policy. No new dependency beyond stdlib `math`.
