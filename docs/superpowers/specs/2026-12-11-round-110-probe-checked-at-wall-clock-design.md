# Round 110 — LLM probe `checked_at` renders monotonic seconds as 1970 timestamps

## The flaw

`probe_llm_health` (`probes.py:281-327`) uses one clock for two jobs:

```python
def probe_llm_health(..., now: Callable[[], float] = time.monotonic, ...):
    ...
    t = now()
    ...
    result = ProbeResult(healthy=healthy, message=message, checked_at=_iso_utc(t))
```

`_iso_utc(ts)` is `datetime.fromtimestamp(ts, tz=timezone.utc)` — it
expects epoch wall-clock seconds. Fed `time.monotonic()` (seconds since
boot, arbitrary origin), the published `checked_at` is epoch-plus-boot-time.
Verified first-hand on `origin/main` (fake transport, default clock):

```
{'healthy': True, 'message': 'LLM backend is reachable.',
 'checked_at': '1970-02-07T01:44:29.574645+00:00', 'cached': False}
```

Every cached and fresh probe result carries a 1970 timestamp into the
Studio health surface and any consumer of the probe route, while TTL
eviction (the monotonic clock's actual job) works correctly. The two
uses of `t` — cache ageing vs human-facing timestamp — were conflated
into one value drawn from the wrong clock by default; injected test
clocks made it look intentional.

## Root cause

Clock-domain confusion: monotonic time is correct for TTL arithmetic
(immune to wall adjustments) and meaningless as a calendar instant.
`_iso_utc` was written for epoch inputs and called with whatever `now`
produced, with no conversion or separation at the call site.

## Decision

Separate the clocks at the probe boundary:

- Cache ageing keeps the injected `now()` (default `time.monotonic`)
  exclusively for TTL/eviction arithmetic — unchanged.
- `checked_at` is stamped from the wall clock (`time.time()`) at probe
  completion, converted via the existing `_iso_utc`.

Injected clocks in tests still control TTL behavior deterministically;
the published timestamp is always a real instant.

## Non-goals

- No change to TTL duration, eviction, cap, or cache keying (R100's
  fingerprint keying untouched).
- No change to `_iso_utc` itself (correct for epoch inputs).
- Round 81's URL validation and Round 100's client lifecycle in this
  file are distinct sites.

## Reuse

- Existing `_iso_utc` epoch conversion — fed the clock it was written for.
- `time.time()` stdlib wall clock (already imported module).
- Screened rounds 1–109 by diff: probes rounds (81 URL validation,
  100 client lifecycle) never touched `checked_at` derivation.
