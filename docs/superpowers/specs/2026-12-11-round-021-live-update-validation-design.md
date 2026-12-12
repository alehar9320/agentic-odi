# Round 21 design: invalid live updates must say "invalid" — identically on both backends

**Status:** approved by the round directive (fresh audit candidate).
Fresh branch from `origin/main`; PRs #1448–#1470 screened.

## Screening

Rounds 1–20: core trust/strategy, MCP gate, studio chat, CLI
token/updater/installer, REST origin/async, marketplace
identity/fetcher/async, key fill/echo, token unification/convergence,
preset badge, doctor probes, replay visibility, survey dedupe. Round 19
hardened *replay* drops in `sqlite_repository.py` and deliberately
deferred the live handlers; round 21 closes that deferral. Round 2
touched `services.update_outcome` ordering, not these repositories'
update methods.

## The flaw

Nine live update methods in `SQLiteRepository` —
`update_customer_outcome`, `update_evidence`, `update_scheduled_work`,
`update_segment`, `update_conversation`, `update_observation`,
`update_study`, `update_strategy`, `update_candidate` — catch
`ValidationError` from `model_validate(current)` and `return None`
(sqlite_repository.py:749, 848, 1252, 1311, 1359, 1471, 1530, 1640, 1776
on main). Their service wrappers map `None` to `*NotFoundError`, so an
invalid update to an *existing* entity is reported as "not found" —
wrong diagnosis, wrong remedy, wrong HTTP-flavoured status at the MCP
boundary. The InMemory mirrors have no such catch: the same invalid
update propagates a raw pydantic `ValidationError` (rejected values in
its message) past the service layer, whose callers handle domain
`OdiError`s. Same call, two backends, two unrelated errors — reproduced
on `origin/main`: invalid `customer_value.importance=999` via
`ODIService.update_customer_outcome` yields pydantic `ValidationError`
(in-memory) vs `CustomerOutcomeNotFoundError: co-1` (sqlite, entity
exists).

Refutation checked: "`None` covers both failure modes by design" — each
method already returns `None` for a genuinely missing entity (the guard
directly above each validation), and every service wrapper maps that
`None` to NotFound. Invalid input was never meant to share that signal;
the remaining update methods (job/step/outcome/…) propagate loudly in
both backends, proving `None`-on-invalid is the anomaly, not the contract.

## Decision

**One shared helper, both backends.** `_validate_update(current, model,
what)` in `repository.py` runs `model_validate` and converts pydantic
`ValidationError` into the domain `ValidationError` with a values-free
detail (`loc: type` pairs, mirroring round 19's log line). The nine
mirrored methods in `InMemoryRepository` call it directly;
`SQLiteRepository` imports it (extending its existing `repository`
import block) and its nine swallow sites become helper calls. Missing
entities still return `None` exactly as today; service wrappers are
untouched, so genuine not-founds keep their current errors and invalid
updates now surface as validation errors on both backends.

Out of scope, recorded: the other update methods (job/step/outcome/
proposal/interview/extracted/outcome-candidate) propagate raw pydantic
errors identically in both backends — loud, not silent — and can adopt
the helper in a later parity pass.

## Reuses

```text
Reuses: round-19 loc/type extraction (no values), domain ValidationError already imported by both repositories, sqlite_repository's existing import block from repository.py
Near-duplicates considered: none — one helper replaces nine swallow sites and nine raw propagations
New code and why: _validate_update in repository.py, imported by sqlite_repository.py; no new API surface
Provenance: n/a — nothing copied
```

## Non-goals

- Normalizing the remaining raw-propagating update methods (loud in both
  backends; separate parity candidate).
- Changing any service-wrapper NotFound mapping for genuinely missing
  entities.
- Replay-path behaviour (round 19 owns it; unchanged here).

## Verification

Red-first tests at both seams (service-level invalid update on both
backends → domain `ValidationError` naming the field, entity unchanged;
missing entity still NotFound; repo-level evidence/segment invalid
updates), then core suites, `verify.py --changed`, and `--default` with
honest reporting.
