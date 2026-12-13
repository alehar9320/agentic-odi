# Round 159 — `odi summary` reports the `--top`-capped count as the total

## Flaw

The summary headline is the number a PM acts on, and it is the size of the
*displayed* list rather than the number of underserved outcomes. Verified
first-hand with 12 outcomes scoring above 10:

- `render_job_summary(..., top=5)` prints `12 captured, 5 underserved`.
- `top=0` prints `12 captured, 0 underserved` and
  `No outcome scores above 10 yet.` — while twelve outcomes score above 10.
- `top=-3` prints `7 underserved` (negative slicing keeps all but the last
  three). The `--top` option also has no `min=`, so the CLI accepts
  negative values.

## Root cause

`render_job_summary` slices `underserved = [... > 10][:top]` before
counting and then reports `len(underserved)` on the headline line, so the
count conflates "how many exist" with "how many we chose to show".

## Fix

Count first, slice second:

1. `underserved_all` = every ranked outcome scoring above 10;
   `shown` = `underserved_all[:max(top, 0)]` for the table/JSON list.
2. The text headline reports `len(underserved_all)`. When the total is
   non-zero but `--top 0` shows none, say so explicitly instead of
   claiming no outcome scores above 10.
3. JSON gains `underserved_count` (the total); the `underserved` list
   stays the shown (capped) list clients already consume.
4. CLI `--top` gets `min=0`; the renderer clamps defensively so direct
   callers cannot slice from the end either.

## Verification

- Pins in `apps/cli/tests/test_summary_cli.py`: `--top 1` still reports
  `2 underserved`; `--top 0` reports the total without the false "none
  above 10" line; JSON carries `underserved_count`; negative `--top` is
  rejected.
- `uv run python scripts/verify.py --changed`.

## Reuse

Reuse rung: existing pattern. Count-then-slice mirrors the
`odi top` canonical-order-before-limit discipline; `min=0` is Typer's
standard range guard. No new surface beyond one additive JSON field.
