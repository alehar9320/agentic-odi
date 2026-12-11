# Round 27 — acceptance is not atomic: a failed status flip duplicates the outcome and orphans its evidence

## The flaw

`accept_candidate` (`packages/core/src/agentic_odi_core/review.py:83-146`)
sequences `_require_proposed` → `add_outcome` → write quote evidence (with a
rollback `try` covering only that write) → flip the candidate status. The
flip at lines 138-145 sits **outside** the rollback `try`, and its return
value is ignored. Two failure shapes follow:

1. The flip raises (store locked/corrupt at that instant): the outcome and
   its evidence persist while the candidate stays `proposed`.
2. The flip returns `None` (row vanished between read and write): acceptance
   silently returns the outcome as if decided, candidate still `proposed`.

Either way an innocent retry accepts again. The retry creates a second
outcome; `add_evidence` dedupe (fingerprint on source/content/raw) then
returns the *first* attempt's evidence row — tied to the orphan outcome — so
the finally-linked outcome ends up with **no evidence at all**.

Reproduced first-hand on `origin/main` (40aa5cdd9) with the flip patched to
raise once: after the failure `outcomes=1, status=proposed`; after retry
`outcomes=2`, evidence still points at the first outcome, linked outcome has
no evidence. This breaks the module's own stated invariant (lines 12, 97-99:
"create exactly one outcome", "a failure can never leave an accepted
candidate without the sentence that produced it").

The same non-atomic shape exists for concurrent deciders: two accepts (or
accept vs reject) can both pass `_require_proposed`, both create outcomes,
and the last unconditional flip wins — `review.py` has no conditional
transition at all, while `reject_candidate`/`merge_candidate` at least check
the flip's `None`.

## Root cause

The rollback boundary was drawn around the evidence write only, treating
the status flip as infallible bookkeeping. But the flip is a store write
like the others, and acceptance is really a three-write transaction
(outcome + evidence + decision) whose atomicity was only ever guaranteed
for the middle write. The decision transition itself is also unconditional:
status is read in `_require_proposed` and later overwritten blindly, so the
"only a proposed candidate can be decided" rule is checked-then-acted
across a window other writers can enter.

## Decision

Make acceptance (and the sibling decisions) failure-atomic and the decision
itself a conditional transition:

1. **Rollback covers the flip.** `_record_quote_evidence` returns the
   written `Evidence`; the evidence write and the flip run inside one
   guarded block. Any exception — or a flip that returns `None` — rolls
   back the evidence row written for this outcome (identified by
   `outcome_id` match) and the outcome, then surfaces the failure.
2. **Conditional transition at the repository layer.** Add
   `update_extracted_candidate_if_status(candidate_id, expected_status, updates)`
   to the `Repository` protocol with both implementations:
   - InMemory: check-and-set under a dedicated lock; no event append
     (mirrors the existing unconditional update, which appends none).
   - SQLite: check-and-append under `self._lock` **and** the store's
     `write_transaction()` (`BEGIN IMMEDIATE`), so the read-decide-append
     sequence cannot be overtaken by another connection between the status
     read and the event append — the exact use that context manager
     documents. Returns `None` when the row is missing or its status is not
     the expected one; callers distinguish via a re-read.
3. **All three verbs flip conditionally** from `PROPOSED`. A `None` flip
   after rollback (accept) or directly (reject/merge) re-reads the
   candidate and raises precisely: `CandidateNotFoundError` if the row is
   gone, `CandidateAlreadyDecidedError` if a concurrent decider won, or
   `StoreError` if the row improbably remains `proposed` (store did not
   apply the write).

`_require_proposed` stays as the early, friendly gate (missing candidate,
no job, no quote) — the conditional flip is the race-proof backstop, not a
replacement for those validations.

## Non-goals

- No change to statement validation, scoring, dedupe semantics of
  `add_evidence`, or the evidence-before-flip ordering (evidence still
  precedes the flip; rollback now covers both).
- Pre-existing orphan outcomes/evidence created by failures before this fix
  are not migrated or re-linked; dedupe against them is unchanged.
- No protocol change beyond the one additive conditional-update method;
  the unconditional `update_extracted_candidate` remains for other callers.
- InMemory event-id accounting for extracted candidates is unchanged (its
  unconditional update appends no event today; the conditional one mirrors
  that).

## Reuse

- `IntentStore.write_transaction()` (`intent_store.py`), built for exactly
  this read-decide-append serialization across connections.
- `SQLiteRepository._lock` per-method locking pattern used by every other
  update method in that class.
- `CandidateAlreadyDecidedError` / `CandidateNotFoundError` already defined
  in `review.py` for the re-read distinction; `StoreError` from `errors.py`.
- The full-dump validation shape of the existing
  `update_extracted_candidate` in both repositories (generated-id safe).
- No new dependency; provenance n/a.
