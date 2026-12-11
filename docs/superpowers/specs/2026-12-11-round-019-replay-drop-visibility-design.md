# Round 19 design: replay must not silently drop events it cannot apply

**Status:** approved by the round directive (fresh audit candidate;
`install.ps1` parity deferred again — still no PowerShell runtime in this
sandbox to validate it, recorded below). Fresh branch from
`origin/main`; PRs #1448–#1468 screened.

## Screening

Rounds 1–18: core trust/strategy (incl. `services.py` ordering, `trust.py`
classification), MCP gate, studio chat, CLI token/updater/installer,
REST origin/async, marketplace identity/fetcher/async, key fill/echo,
token unification/convergence, preset badge, installer signature,
doctor probes. The SQLite event-replay merge path
(`sqlite_repository._merge_updates`) was touched by none of them
(round 2 touched `services.update_outcome`, not replay).

## The flaw

`SQLiteRepository._merge_updates` (`sqlite_repository.py:458-468`) is the
single funnel for every `*_UPDATED` event during replay (18 call sites in
`_apply_event`). On `ValidationError` it does `pass`: the entity keeps its
pre-event state and the event vanishes — no log, no counter, no signal.
The store then reports a state that never happened, and nothing anywhere
says data was lost.

Same-version writers validate the merged record before appending, so
their own events always replay cleanly (the Round 1 audit refuted
reachability there). The reachable triggers are the ones replay exists
for: opening a store written by a *different* build (schema drift —
a field this build's validators reject), a synced peer's events
(`intent_store` sync), or a corrupt/tampered row. In every case the
current behaviour is identical: silent divergence between the event log
(the source of truth) and the materialized state, with the user none the
wiser. Reproduced on `origin/main`: append an `OUTCOME_UPDATED` event with
`importance: 999.0` directly to the store, reopen — importance stays at
the pre-event value and not one log line is emitted.

Refutation checked: "fail the whole open on one bad event" — bricking
the store for one foreign-version update is worse than dropping it; the
event log retains the record for a newer build to apply. The defect is
the *silence*, not the drop.

## Decision

**Log the drop, keep the replay.** `_merge_updates` catches
`ValidationError` as today (entity unchanged, replay continues) but first
emits a `WARNING` via the module logger naming the model, entity id, and
the validation failure's field locations + error types — never the
rejected values themselves (update payloads can carry statement text).
One line per dropped event: rare and pathological in practice, and
grep-able when a user reports "my edit disappeared".

Deliberately unchanged: the other `ValidationError` handlers in live
update methods (they return `None` to a caller who can see the failure —
visible, not silent), and `intent_store`'s documented best-effort
close/checkpoint swallows.

## Reuses

```text
Reuses: _merge_updates as the single replay funnel (18 call sites inherit the fix at once), stdlib logging (repo-wide convention), pydantic error loc/type extraction (no payload values logged)
Near-duplicates considered: none — one handler, one log line
New code and why: module logger + warning in the existing except branch; no new API surface
Provenance: n/a — nothing copied
```

## Non-goals

- Failing replay/open on a bad event (availability: newer-build stores
  must still open; the log retains the event for the newer build).
- A dropped-events counter or health surface (log line is the visibility
  contract this round; a counter can follow if a consumer appears).
- `install.ps1` signature parity (deferred: no `pwsh` in this sandbox to
  execute or syntax-check it, and CI exercises it only post-release;
  recorded as the standing follow-up candidate in the PR body).

## Verification

Red-first tests in `test_sqlite_repository.py` (corrupt replay event:
state unchanged **and** a WARNING naming the entity is logged without the
rejected value appearing; valid updates still apply), then core suite,
`verify.py --changed`, and `--default` with honest reporting.
