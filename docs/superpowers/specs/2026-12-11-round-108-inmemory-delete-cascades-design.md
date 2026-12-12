# Round 108 — InMemory `delete_job`/`delete_step`/`delete_outcome` leave orphan extracted candidates, decisions, and survey sets

## The flaw

The two repositories implement the same cascades twice: SQLite live
deletes append the `*_DELETED` event and `_sync()` replays it through
`_apply_event` (single cascade path), while `InMemoryRepository`
hand-cascades in each delete method. The hand-written copies drifted:

| delete | replay (SQLite) also does | InMemory does |
|---|---|---|
| `delete_job` | delete extracted candidates (by job), `_cascade_decisions()`, `_drop_orphan_survey_input_sets()` | **missing all three** |
| `delete_step` | delete extracted candidates (by step), `_cascade_decisions()`, `_drop_orphan_survey_input_sets()` | **missing all three** |
| `delete_outcome` | delete extracted candidates (by outcome), `_cascade_decisions()` | **missing both** (survey pop exists) |

Verified first-hand on `origin/main` (`InMemoryRepository`, job→step→
outcome + extracted candidate + decision/bet/measurement + survey set):
after `delete_job`, all five groups survive — `extracted=['ec1']`,
`decisions=['d1']`, `bets=['b1']`, `measurements=['m1']`,
`survey_sets=['out-1']` — while the SQLite backend (same operations via
replay) clears them. The in-memory backend is the test/demo backend:
every test, fixture, and demo workspace runs on it, so cascades that
only work after restart are cascades that appear not to exist — orphan
decisions still count bets, orphan survey sets still describe deleted
outcomes, extracted candidates for dead jobs still list.

The existing parity test (`test_job_delete_cascades_interviews_and_quotes`)
covers only interviews/quotes/outcome-candidates — the three groups the
InMemory path happens to handle — which is why the drift survived.

## Root cause

Cascade logic duplicated across backends with asymmetric maintenance:
replay cascades grew (extracted candidates, decision cascades, survey
retention all landed after the InMemory deletes were written), and no
parity test exercised those entity groups through a delete. The
persistence-parity module exists precisely to catch this class
("fails loudly when a field is added to one and forgotten on another")
but its delete coverage stopped at interviews.

## Decision

Mirror the replay cascades in `InMemoryRepository`, helper-for-helper:

- Add `_cascade_decisions()` and `_drop_orphan_survey_input_sets()` to
  `InMemoryRepository`, byte-for-byte the SQLite implementations
  (orphan decisions by missing subject → bets → measurements; survey
  sets whose outcome is gone).
- `delete_job`: delete extracted candidates for the job, then cascade
  decisions, and drop orphan survey sets.
- `delete_step`: delete extracted candidates for the step, cascade
  decisions, drop orphan survey sets.
- `delete_outcome`: delete extracted candidates for the outcome and
  cascade decisions.
- Placement mirrors `_apply_event` ordering per delete type; all other
  InMemory cascade steps unchanged.

## Non-goals

- No change to SQLite/replay behavior (it is the reference semantics).
- No unification refactor (shared cascade module) — the parity tests
  are the guard; this round restores parity, not architecture.
- Service-layer delete validation untouched.

## Reuse

- SQLite's `_cascade_decisions`/`_drop_orphan_survey_input_sets`
  implementations verbatim (same dict shapes).
- `test_persistence_parity.py` extended so the next forgotten cascade
  fails there first.
- Screened rounds 1–107 by diff: Round 94 touched replay drop logging in
  `sqlite_repository.py`; InMemory delete methods untouched since their
  cascade rewrites.
