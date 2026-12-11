# Round 23 — evidence proposals silently override explicit job/step links

## The flaw

`HeuristicProposalStrategy` (`packages/core/src/agentic_odi_core/mapping.py`)
routes evidence to a job and step before proposing an outcome the caller can
approve into a scored `Outcome` (`services.py` `approve_proposal`, which
refuses only a `None` job). Two routing paths override the caller's explicit
links:

1. `_route_to_job`: when `evidence.job_id` is set but that job is not among
   the candidates (deleted, or in another store), the loop simply falls
   through to term-overlap routing and routes the evidence to an unrelated
   job instead of leaving it unmatched.
2. `_route_to_step`: never reads `evidence.step_id` at all (the field exists
   on the model, `models.py:474`); the step is always re-derived lexically,
   so an explicit step loses to any higher-overlap sibling step.

Reproduced on `origin/main` (40aa5cdd9): evidence explicitly linked to a
missing `job-A-MISSING` produces a proposal with `job_id="job-B"`; evidence
explicitly linked to `step-A` (same job, low overlap) produces
`step_id="step-B"` (the lexical winner). The proposal rationale then reports
the wrong job/step as fact.

## Root cause

The explicit-link branch in `_route_to_job` was written as a hint ("route
there if present") rather than as authoritative caller intent: absence from
the candidate list means "the named job is not routable here", not "guess
another job". `_route_to_step` was never given the explicit branch at all.
Both gaps share one shape — explicit metadata loses to a lexical guess — so
approval can write a confidence-weighted scored outcome into the wrong
job/step tree and pollute opportunity rankings, silently.

## Why it matters

Evidence links are the human/connector's own attribution. Overriding them
misattributes customer evidence to an unrelated job, and the resulting
proposal looks routed-on-purpose (rationale states it as fact). The service
already has the honest failure mode for this situation — `approve_proposal`
refuses a proposal whose `job_id` is `None` — but the router never produces
that `None` for a dangling explicit link.

## Decision

Treat explicit links as authoritative in both routers:

- `_route_to_job`: if `evidence.job_id is not None`, return that job when it
  is among the candidates, otherwise return `(None, None)` — unmatched, no
  lexical fallthrough. Unlinked evidence keeps today's term-overlap routing.
- `_route_to_step`: if `evidence.step_id is not None`, return it only when
  that step exists among the candidates **and belongs to the routed job**;
  otherwise return `None` (no step — and no lexical substitution). Unlinked
  evidence keeps today's lexical routing. A step belonging to another job is
  just as dangling for this proposal as a missing one.

Existing pins must keep holding: a found explicit job routes even with zero
term overlap (`test_linked_evidence_routes_to_its_own_job`), and unlinked
evidence still routes by overlap.

## Non-goals

- No change to complaint extraction, scoring, statement composition, or
  `approve_proposal` (its existing `None`-job refusal becomes reachable for
  dangling links, which is the point).
- No new fields, schema, or protocol surface; `Evidence.job_id/step_id`
  already exist.
- Lexical routing for unlinked evidence is unchanged, thresholds included.

## Reuse

- The routers' own return shapes (`(None, None)` / `None` for unmatched) and
  the existing candidate-list scans; no new helper needed beyond the
  explicit branches mirroring the job router's existing found-case scan.
- `approve_proposal`'s `None`-job refusal in `services.py` is the downstream
  guard this fix feeds; no service change.
- No new dependency and nothing copied; provenance n/a.
