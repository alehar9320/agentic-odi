# Signals

A "catch up" feed is only worth opening if every item is true. This document is
the design behind the signal inbox; the operational surface is described in
[The signal inbox](notifications.md).

## What it is

A **Signal** is a record that something actually changed in the ODI data. It is
written by `ODIService` at the moment the change happens, stored as an event in
the same append-only log as everything else, and read back by the CLI, MCP
clients, and the Studio bell.

There are exactly six kinds, each tied to one emitter:

| Kind | Emitted when | Severity |
|---|---|---|
| `job_added` | `add_job` | info |
| `outcome_scored` | an outcome's importance or satisfaction changed | info |
| `opportunity_crossed` | an opportunity score enters or leaves the `underserved` bucket | urgent on entry, notice on exit |
| `evidence_ingested` | `add_evidence` | info |
| `evidence_promoted` | `promote_evidence` turns evidence into an outcome | notice |
| `job_map_completed` | a job map covers all eight stages | notice |

Deletions emit nothing: removing a record is not news worth interrupting for.

## Where 10 is the line

`classify_opportunity` in `packages/core/src/agentic_odi_core/evaluation.py` is
the one definition: **underserved is strictly above 10**, exactly 10 is
appropriately served, and below 10 is overserved. `opportunity_crossed` reads
that same bucket, so it fires on a change of bucket and nowhere else.

| Move | Bucket change | Signal |
|---|---|---|
| 9 → 10 | overserved → appropriate | `outcome_scored` only |
| 10 → 11 | appropriate → underserved | `outcome_scored` + urgent crossing |
| 11 → 10 | underserved → appropriate | `outcome_scored` + notice crossing |
| 10 → 9 | appropriate → overserved | `outcome_scored` only |

Reaching exactly 10 is a real change and stays news as `outcome_scored`; it is
not a crossing, because nothing became underserved. An unscored outcome that
gets its first score above 10 does cross — the bucket changed — and one whose
scores are removed leaves it.

The title carries the direction and both scores (`Opportunity score 10.0 -> 11.0
(up): …`) rather than naming the threshold it may never have touched.

## Why events, not a notifications table

The store is already event-sourced. Writing signals as events means read and
dismissed state survives a reload for free, replays with the rest of the
history, and cannot drift from the data it describes. A separate notifications
table would need its own migration, its own persistence rules, and a join to
explain what each row is about.

A signal is also **never cascade-deleted** with the record it names. The inbox
is a history; history outlives the thing it is about.

## Identity and dedupe

`fingerprint = sha256("kind|subject_kind|subject_id|discriminator")`, with the id of
the store event that carried the change appended when the emitter passes one:
`sha256("kind|subject_kind|subject_id|discriminator|source_event_id")`. Recording a
signal whose fingerprint already exists returns the existing record instead of
creating a second one. This is what makes an ingest re-run safe: the inbox does
not grow by one row per retry.

The discriminator is the value the subject landed on, which cannot separate a retry
from a second real change that happens to land on the same value — a score taken
`8 → 5 → 8` would look like the first `8` again. The source event id names the write
instead of the value: one write is one id, so replaying a change stays one signal
while a later change is its own item, whatever it lands on. Emitters that do not
pass an id keep the four-field fingerprint, and rows stored before this keep theirs.

## Attention budget

`SignalBudget` caps what the feed surfaces: at most
`AGENTIC_ODI_SIGNAL_BUDGET` signals per day (default 20). `urgent` signals bypass
the cap. Suppressed signals stay in the store and stay reachable by id; they are
hidden from the feed and the unread count only. A budget is a statement that
attention is finite — without it, a busy ingest turns the bell into noise.

## The rule a signal must obey

A signal must describe **something that happened**. No reminders, no "you
should", no generated encouragement, no item whose subject cannot be looked up.
Nothing in the Studio can fabricate a signal: the three example signals live
only in `apps/studio/src/components/notifications/__fixtures__/signals.ts`,
imported by tests, never by the app.

A signal and the write it announces land together or not at all (#473).
These service methods run inside `Repository.transaction()` in
`services.py` — the `@_transactional` decorator, or an explicit
`with self.repo.transaction():` where the method validates its input
first so a rejected record never opens a boundary: `promote_evidence`,
`add_job`, `update_outcome`, `update_step`, `save_segment`, survey
import/commit, and candidate merge. Methods outside that list (for
example `add_step`, `add_evidence`, `propose_strategy`) still write
their record first and announce it second, so a failed signal write
there leaves the record behind.
On SQLite the block is one `BEGIN IMMEDIATE` transaction
(`IntentStore.write_transaction` in `intent_store.py`) — the single
writer serializes concurrent batches and readers see all-or-none; on
failure the projection is re-read from the surviving log. InMemory
snapshots its tables and restores them on failure. A signal can
therefore never exist for a write that did not happen, and a failed
promotion leaves no outcome, link, or `EVIDENCE_PROMOTED` signal behind.

## Surfaces

- **MCP tools:** `list_signals`, `mark_signal_read`, `dismiss_signal`.
- **CLI:** `odi signals list|unread|read|dismiss`.
- **Studio API:** `GET /api/signals`, `GET /api/signals/unread-count`,
  `POST /api/signals/{id}/read`, `POST /api/signals/{id}/dismiss`.
- **Studio:** bell badge, Catch Up lens, keyboard-operable cards, `aria-pressed`
  filter toggles.

There is no browser-side notification store; everything shown comes from the
store.

## What the alternatives were

- **Poll the data and diff it.** Rejected: the store already knows when a write
  happens, and a poller would need its own notion of "changed since" plus a
  cache that can be wrong.
- **Client-side notifications.** Rejected: a browser tab's state is not a
  record, it disappears on reload, and it cannot be read by the CLI.
- **Unbounded feed.** Rejected: an unbounded bell is a log, not a signal.

## What this does not do

- It does not push anything: no email, no OS notification, no webhook. Delivery
  is pull.
- It does not summarize a day or generate a briefing; that is
  [#95](https://github.com/alehar9320/agentic-odi/issues/95).
- It does not emit for deletions, reads, or connector failures — connector and
  agent-work kinds are future work, not part of the six.
- It does not dedupe across kinds or subjects; fingerprints are per transition.
- It does not let the model author a signal directly. Only the service emitters
  write them.
- It does not carry the onboarding funnel. Those five names are `FUNNEL_EVENT`s in
  the same append-only log — counts an operator checks, never news, never in the
  bell. See [The onboarding funnel](funnel.md).
