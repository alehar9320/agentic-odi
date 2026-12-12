# Round 78 — Velocity telemetry accepts bool/negative/NaN/Infinity as reported cost

## The flaw

`compute_velocity` (`scripts/factory_queue.py`, cost block) trusts the
self-reported `cost_usd` field wholesale:

```python
if isinstance(meta, dict) and isinstance(meta.get("cost_usd"), (int, float)):
    reported_costs.append(float(meta["cost_usd"]))
```

Reproduced first-hand on `origin/main`:

- `{"cost_usd": true}` → `reported_cost_usd: 1.0` (bool is an `int`
  subclass; a malformed metadata value becomes one dollar of spend).
- `{"cost_usd": -50}` → `reported_cost_usd: -50.0` (negative spend summed
  into the total).
- `NaN`/`Infinity` literals (accepted by `json.loads`) flow in unchecked:
  sums become NaN/Infinity and round-trip into the queue payload as
  invalid JSON numbers.

The metadata block is agent-authored free text; its cost figure is
telemetry the maintainers read as "honest per-vendor cost telemetry"
(the function's contract). Unvalidated, a single malformed block poisons
the aggregate for the whole window.

## Root cause

Type-shape validation (`isinstance` number) without value validation.
`pr_labels.telemetry_labels` already documents the bool trap for its own
field ("``is True`` rather than a truthiness test: a string "false" or
the integer 1 is not the boolean the contract asks for") — the cost
consumer never applied the mirror-image guard (a boolean is not a
number), nor finiteness/non-negativity checks the survey parser applies
to every numeric input (`survey._number`).

## Decision

Accept a reported cost only when it is a real, finite, non-negative
number:

```python
cost = meta.get("cost_usd")
if (
    isinstance(cost, (int, float))
    and not isinstance(cost, bool)
    and math.isfinite(cost)
    and cost >= 0
):
    reported_costs.append(float(cost))
```

Invalid values are ignored (not errors): telemetry `None` already means
"no usable reported cost in this window", and one bad block must not
break the queue build. Valid `0` still reports `0.0` — distinguishable from
unreported, as today.

## Non-goals

- No change to metadata parsing elsewhere (`telemetry_labels` untouched).
- No upper bound on legitimate cost (large finite spend is data, not error).
- Velocity window/vendor sites (rounds 72/77) untouched.

## Reuse

- `survey._number`'s finite-and-in-range discipline as the validation
  precedent; `telemetry_labels`' bool-trap awareness as the local idiom.
- Existing velocity tests extended with cost-value pins.
- Screened rounds 1–77: round 72 (author type) and round 77 (window
  bounds) touched adjacent lines of `compute_velocity` — the cost
  validation lines are untouched by both diffs.
