# Round 30 — ConsentGate approval is bound to an integer id, not to the approved tool call (consent laundering)

## The flaw

`ConsentGate` (`packages/core/src/agentic_odi_core/consent.py`) is the
product's consent rule in code: acting tools are proposals until the person
approves them. But approval is keyed **only by the integer proposal id**:

- `approve()` pops the pending entry by `proposal.id` and records the id in
  `_approved: set[int]` — it never compares the object being approved with
  the pending snapshot (`request()` stored the real `Proposal`, which
  `approve` discards unread).
- `execute()` checks id membership, then runs `action(proposal.arguments)`
  on the **caller-supplied** `Proposal` object. Tool and arguments are never
  compared with what was requested or approved.

Verified first-hand on `origin/main` (40aa5cdd9): a proposal shown as
`add_job {"name": "Harmless"}` can be approved via a forged
`Proposal(id=1, tool="delete_job", arguments={"job_id": "job-1"})` and that
forged call executes; likewise after a genuine approval, `execute` with a
swapped proposal of the same id runs the swapped arguments. The human
consented to one `(tool, arguments)`; the agent executes another under the
same id — the definition of consent laundering. This breaks the gate's own
contract ("only then may it run", constitution rule 3's explicit-consent
requirement for acting tools).

The realistic reachability is the documented integrator pattern
(`examples/agent_client/client.py`): rebuild a `Proposal` from the agent's
tool call after showing/approving by id. The Studio's own approval registry
does not have this flaw — it captures the original arguments in a closure
and approval can only resolve that future (`studio/chat.py`).

## Root cause

The gate stores the full pending `Proposal` but treats it as a queue of ids:
both decision points (`approve`, `execute`) were written as id-membership
checks against a pending dict / approved set, so the snapshot that
`request()` carefully stored is never consulted again. Identity (an int
counter anyone can forge in a fresh `Proposal(...)`) was confused with
authentication (equality with the snapshotted call). A secondary gap: the
snapshot itself is a shallow `dict(arguments)` copy, so nested argument
values remain aliasable by the caller between request and execution.

## Decision

Bind every step to the snapshotted proposal:

1. `_approved` becomes `dict[int, Proposal]` holding the **pending
   snapshot** object itself (not the caller-supplied one).
2. `approve(proposal)` requires `proposal == pending[id]`; a mismatch
   raises `ValueError` and leaves the genuine pending proposal untouched
   (a forged approval cannot consume or replace it). On a match, the stored
   snapshot moves to `_approved`.
3. `execute(proposal, action)` requires `proposal == _approved[id]`; on a
   mismatch it raises `ValueError` **without consuming the approval** (the
   genuine call can still run) and never invokes `action`. On a match it
   pops the approval first (exactly-once, as today) and invokes
   `action(stored.arguments)` — the approved snapshot's arguments, never
   the caller's object.
4. `decline(proposal)` likewise only drops an exact snapshot match
   (returns `False` otherwise, pending intact) — a forged decline cannot
   silently cancel someone else's pending proposal.
5. `request()` deep-copies `arguments` into the snapshot, so later caller
   mutation of nested argument values cannot rewrite what was shown to the
   person.

Public signatures are unchanged (`request`/`pending`/`approve`/`decline`/
`execute` keep their shapes and existing error types: `ValueError` for
unknown/mismatched proposals, `ConsentRequired` while still pending), so
the example client and tests keep working; only forged-object behavior
changes.

## Non-goals

- No change to which tools are acting vs read-only (derived from
  `TOOL_SPECS`, pinned by existing tests).
- No persistence of approvals across processes; the gate remains in-memory
  per process, as today.
- No change to Studio's `ApprovalRegistry` (already binds by closure capture).
- Proposal ids remain sequential ints; uniqueness is not the flaw — binding
  is.

## Reuse

- The stored pending `Proposal` snapshot `request()` already keeps in
  `_pending` — the fix consults it instead of discarding it (dataclass
  equality on the frozen `Proposal`).
- Existing error types (`ValueError`, `ConsentRequired`) and exactly-once
  pop-before-run ordering in `execute`.
- Studio `ApprovalRegistry`'s capture-the-original-arguments pattern as the
  in-codebase precedent for binding approval to the shown call.
- No new dependency (stdlib `copy.deepcopy` for argument snapshots);
  provenance n/a.
