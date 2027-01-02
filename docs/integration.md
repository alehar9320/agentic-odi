---
title: Integrate an Agent
blurb: Connect an external agent over MCP: connect, read, write under consent, and errors.
nav_group: Build
nav_order: 11
slug: integration
---

# Integrate an external agent

Agentic ODI exposes its whole tool surface over the Model Context Protocol
(MCP), so an agent you already run — Claude, an SDK app, a script — can read
and write the ODI store without going through the Studio. This guide covers the
four things an integrator needs: how to connect, how to read, how to write
under consent, and how errors come back. It is written against the code that
ships, and every call below is executed by
[`tests/test_integration_example.py`](../tests/test_integration_example.py)
against a real server.

The runnable companion is
[`examples/agent_client/`](../examples/agent_client/): a small client you can
read in one sitting and run with:

```bash
uv run python -m examples.agent_client.client
```

## 1. Connect

The server is a [FastMCP](https://github.com/jlowin/fastmcp) server. Point a
`fastmcp.Client` at it — in-process for a test, or at the running endpoint for a
real deployment:

```python
from fastmcp import Client
from agentic_odi_mcp_server import mcp

async with Client(mcp) as client:
    tools = await client.list_tools()
    print(sorted(tool.name for tool in tools))
```

`list_tools()` is the discovery call. It returns the live registry — the same
42 tools the contract declares — so an agent can build its tool list at runtime
instead of hard-coding names.

When connecting over HTTP (default `http://localhost:8000/mcp`), the server
always requires the per-install bearer token issued on first boot to
`~/.config/agentic-odi/studio-token` (or `$XDG_CONFIG_HOME/agentic-odi/studio-token`
when `XDG_CONFIG_HOME` is set; override the file path with
`AGENTIC_ODI_STUDIO_TOKEN`). External clients pass
`Authorization: Bearer <token>`; local Python clients can attach it only for
loopback URLs via `agentic_odi_core.sidecar_token.sidecar_auth_headers(url)`.

### Read the contract before you call it

Two read-only tools describe the surface and the data, so an agent can learn
both without guessing:

- `get_capabilities_manifest` returns machine-readable JSON: every tool with its
  summary, effect, arguments, required subset, return description, and ODI
  stage.
- `get_odi_schema` returns the canonical JSON schema for every entity.

## 2. Read

Reads are the read-only tools — every name starting with `get_` or `list_`. They
never need consent and never change the store.

### Page every list

List tools take `limit` and `offset`. Walk them by page length: a page shorter
than the page size means there is no next page. Do not assume a total; the
store grows between calls.

```python
async def read_all_jobs(client, page_size=50):
    jobs, offset = [], 0
    while True:
        page = json.loads(
            (await client.call_tool("get_jobs", {"limit": page_size, "offset": offset}))
            .content[0]
            .text
        )
        jobs.extend(page)
        if len(page) < page_size:
            return jobs
        offset += page_size
```

### Read a score, and the honest empty state

`get_outcome_score` returns an outcome's sample: its `importance`,
`satisfaction`, `opportunity_score`, and `sample_size`. An outcome with no
scores returns `null` for the numbers — a sample that has not been taken, not a
measured zero. **Render "nothing yet"; never coerce a `null` to `0`.** An
opportunity score of `0` would be a claim about the customer that no one made.

### Check a statement before you save it

`evaluate_outcome` checks a desired-outcome statement against the ODI format
(direction, unit of measure, object of control, contextual clarifier) and
returns `valid`, the parsed parts, and any `issues`. Call it before a write: an
invalid statement is rejected by `add_outcome` and `accept_candidate` anyway,
and the tool tells you why in the same shape.

## 3. Write, under consent

Writes are the acting tools: everything that is not read-only. A write changes
someone's workspace, so it is a **proposal** until a person agrees. The MCP
protocol does not carry an actor — it does not say *who* is asking — so your
integration supplies that decision out of band. The product's own gate is
`agentic_odi_core.consent.ConsentGate`, and reusing it keeps your client's rule
identical to the Studio's:

```python
from agentic_odi_core.consent import ConsentGate
from agentic_odi_core.errors import ConsentRequired

gate = ConsentGate()
proposal = gate.request("add_job", {"name": "Onboard customers"})
# ... a person approves ...
gate.approve(proposal)
created = gate.execute(proposal, lambda args: run_tool(client, args))
```

The gate's guarantees, which your integration inherits:

- An acting call **does nothing** until it is approved. `execute` on a pending
  proposal raises `ConsentRequired` and the store is untouched.
- A **declined** proposal never runs.
- An approval **runs exactly once**; a second `execute` raises.
- Read-only tools do not need a gate and `request` refuses to open one for them.

The acting set is derived from the tool contract, so a tool added to the server
is treated as acting until it is deliberately classified read-only.

## 4. Errors

A tool never raises across the MCP boundary; it returns its result or an error
string beginning with `Error:`. Branch on the prefix, not on a status code:

```python
text = (await client.call_tool("get_job", {"job_id": "missing"})).content[0].text
if text.startswith("Error:"):
    ...  # e.g. "Error: Job with ID missing not found."
```

The same failures have typed exceptions inside the process
(`agentic_odi_core.errors`), each mapping to an HTTP status for the sidecar:
`ValidationError` → 400, `NotFoundError` → 404, `ConflictError` → 409,
`RateLimitError` → 429, `ConsentRequired` → 403, `StoreError` → 500,
`SerializationError` → 502. If you embed the core package directly rather than
the MCP endpoint, catch `OdiError` and use `error_status` to translate.

## The tool surface

<!-- BEGIN GENERATED TOOLS (scripts/integration_guide.py) -->

137 tools. Generated from the tool contract in `packages/core/src/agentic_odi_core/contract.py` and the server source; the effect column is the write contract, read from `TOOL_SPECS`.

| Tool | Effect | Stage | Required arguments | Purpose |
| ---- | ------ | ----- | ------------------ | ------- |
| `add_job` | `write` | 1 | `name` | Create a Job-to-be-Done. |
| `get_jobs` | `read` | 1 | — | List Jobs, one page at a time. |
| `get_job` | `read` | 1 | `job_id` | Fetch one Job by id. |
| `update_job` | `write` | 1 | `job_id` | Rename a Job or change its description. |
| `delete_job` | `destructive` | 1 | `job_id` | Delete a Job and everything under it. |
| `add_step` | `write` | 3 | `job_id`, `name`, `order` | Add a step to a Job's map. |
| `get_job_map` | `read` | 3 | `job_id` | Return a Job's ordered steps, one page at a time. |
| `get_step` | `read` | 3 | `step_id` | Fetch one step by id. |
| `update_step` | `write` | 3 | `step_id` | Rename a step or move it in the order. |
| `delete_step` | `destructive` | 3 | `step_id` | Delete a step. |
| `add_outcome` | `write` | 2 | `job_id`, `statement` | Record a desired outcome; a score must carry its claim_check. |
| `get_outcomes` | `read` | 2 | `job_id` | List the desired outcomes of a Job or step, one page at a time. |
| `get_outcome` | `read` | 2 | `outcome_id` | Fetch one desired outcome by id. |
| `update_outcome` | `write` | 2 | `outcome_id` | Edit an outcome's statement or scores. |
| `delete_outcome` | `destructive` | 2 | `outcome_id` | Delete a desired outcome. |
| `add_customer_outcome` | `write` | — | `job_id`, `customer_value`, `business_value` | Record a customer outcome with customer and business value. |
| `get_customer_outcome` | `read` | — | `outcome_id` | Fetch one customer outcome by id. |
| `list_customer_outcomes` | `read` | — | — | List customer outcomes, optionally for one Job, one page at a time. |
| `update_customer_outcome` | `write` | — | `outcome_id` | Edit a customer outcome's values. |
| `delete_customer_outcome` | `destructive` | — | `outcome_id` | Delete a customer outcome. |
| `add_alternative` | `write` | 2 | `job_id`, `name`, `kind` | Record what a customer uses today for one Job. |
| `get_alternative` | `read` | 2 | `alternative_id` | Get a single Alternative by ID. |
| `list_alternatives` | `read` | 2 | — | List the Alternatives recorded for a Job. |
| `delete_alternative` | `destructive` | 2 | `alternative_id` | Delete an Alternative and its links. |
| `link_alternative` | `write` | 2 | `outcome_id`, `alternative_id`, `adequacy` | Rate one Alternative against one Outcome with the customer's adequacy. |
| `unlink_alternative` | `write` | 2 | `outcome_id`, `alternative_id` | Remove one Alternative-to-Outcome link. |
| `get_outcome_alternatives` | `read` | 2 | `outcome_id` | The Alternatives recorded for one Outcome, with each adequacy rating. |
| `get_has_existing_solution` | `read` | 2 | `outcome_id` | Whether an existing solution is recorded: yes, nothing linked, or not asked. |
| `add_solution` | `write` | 2 | `title`, `hypothesis`, `outcome_ids` | Propose a solution for one or more underserved outcomes (Stage 6). |
| `list_solutions` | `read` | — | — | List proposed solutions, filtered by job or status, newest first. |
| `update_solution` | `write` | — | `solution_id` | Move a proposed solution through its life (proposed, accepted, rejected, parked). |
| `list_alternative_links` | `read` | 2 | `job_id` | Every recorded alternative for one Job, each with its outcome and adequacy. |
| `add_evidence` | `write` | — | `source_name`, `source_kind`, `name`, `content` | Attach a research record as evidence. |
| `get_evidence` | `read` | — | `evidence_id` | Fetch one evidence record by id. |
| `list_evidence` | `read` | — | — | List evidence, optionally for one Job, one page at a time. |
| `delete_evidence` | `destructive` | — | `evidence_id` | Delete an evidence record. |
| `add_interview` | `write` | — | `title`, `participant_label` | Record a research interview (who, when, the job it informs). |
| `get_interview` | `read` | — | `interview_id` | Get a single Interview by ID. |
| `list_interviews` | `read` | — | — | List interviews, optionally filtered by job. |
| `delete_interview` | `destructive` | — | `interview_id` | Delete an Interview and its cascading quotes. |
| `add_quote` | `write` | — | `interview_id`, `text` | Append a verbatim quote to an interview. |
| `list_quotes` | `read` | — | `interview_id` | List an interview's quotes in ordinal order. |
| `import_transcript` | `write` | — | `text`, `title`, `participant_label` | Parse a transcript and persist it as one interview with its quotes. |
| `extract_candidates` | `write` | — | `quote_id` | Propose outcomes from one quote; proposes, accepts nothing. |
| `list_candidates` | `read` | — | — | List proposed outcomes, optionally by quote, Job, or status, one page at a time. |
| `get_candidate` | `read` | — | `candidate_id` | Fetch one proposed outcome by id. |
| `update_candidate` | `write` | — | `candidate_id` | Update an outcome candidate's review state or statement. |
| `delete_candidate` | `destructive` | — | `candidate_id` | Delete an OutcomeCandidate. |
| `promote_evidence` | `write` | — | `evidence_id`, `target` | Promote a record into a Job, outcome, or customer outcome. |
| `compare_outcomes` | `write` | 6 | `outcome_ids` |  |
| `set_outcome_value` | `write` | 6 | `outcome_id`, `estimate` |  |
| `get_roadmap` | `read` | 6 | `job_id` |  |
| `record_decision` | `write` | 6 | — | Record a decision about a subject, with its rationale. |
| `get_decision` | `read` | 6 | `decision_id` |  |
| `list_decisions` | `read` | 6 | `job_id` |  |
| `review_decision` | `write` | 6 | `decision_id`, `today` |  |
| `render_memo` | `read` | 6 | `decision_id` |  |
| `render_stakeholder_message` | `read` | 6 | `decision_id` |  |
| `get_outcome_history` | `read` | 6 | `outcome_id` | List the accepted score snapshots for an Outcome, oldest first. |
| `get_outcome_delta` | `read` | 6 | `outcome_id` | The signed score change across an Outcome's recorded snapshots. |
| `get_outcome_interval` | `read` | 4 | `outcome_id` | The stored band and its provenance for an Outcome, or a no-band result. |
| `get_outcome_inputs` | `read` | 4 | `outcome_id` | The paired survey inputs a stored band was reproduced from, or a no-inputs result. |
| `import_survey` | `write` | 4 | `rows` | Land a survey's per-outcome means, sample and band on matching Outcomes. |
| `get_survey_import_plan` | `read` | 4 | `rows` | Plan a survey import without writing: every row's fate and line number. |
| `commit_survey_import` | `write` | 4 | `rows` | Write a survey import only when every row resolves; otherwise refuse. |
| `rank_outcomes` | `write` | 4 | `job_id` | Rank a Job's Outcomes by evidence strength into measured/thin/none sections. |
| `record_bet` | `write` | 6 | `decision_id`, `outcome_id`, `hypothesis`, `target`, `measure_by` |  |
| `get_bet` | `read` | 6 | `bet_id` |  |
| `list_bets` | `read` | 6 | — |  |
| `advance_bet` | `write` | 6 | `bet_id`, `status` |  |
| `add_disproof` | `write` | 6 | `bet_id`, `metric`, `operator`, `threshold`, `by_date`, `rationale` | Commit a typed disproof condition before a bet runs. |
| `remove_disproof` | `write` | 6 | `bet_id`, `index` | Remove a disproof condition from a bet that is not yet measured. |
| `evaluate_disproof` | `read` | 6 | `bet_id` | Judge each committed disproof condition: disproved, holding or no_data. |
| `add_segment` | `write` | 6 | `job_id`, `name`, `criterion`, `outcome_ids` |  |
| `get_segment` | `read` | 6 | `segment_id` |  |
| `list_segments` | `read` | 6 | — |  |
| `delete_segment` | `destructive` | 6 | `segment_id` |  |
| `suggest_segments` | `read` | 6 | `job_id` |  |
| `accept_segment_candidate` | `write` | 6 | `job_id`, `fingerprint` |  |
| `get_segment_profile` | `read` | 6 | `segment_id` |  |
| `choose_strategy` | `write` | 6 | `segment_id`, `kind`, `rationale`, `expected_effect` |  |
| `get_strategy` | `read` | 6 | — | Get the most recently recorded innovation strategy. |
| `list_strategies` | `read` | 6 | — |  |
| `evaluate_outcome` | `read` | 2 | `statement` | Check a statement against the ODI format before saving it. |
| `get_odi_schema` | `read` | — | — | Return the canonical JSON schema for every ODI entity. |
| `compute_opportunity` | `read` | 4 | `importance`, `satisfaction` | Score an importance and satisfaction pair. |
| `explain_opportunity` | `read` | 4 | `importance`, `satisfaction` |  |
| `get_odi_framework_guidelines` | `read` | — | — | Say which tool to use at each stage of ODI. |
| `get_capabilities` | `read` | — | — | Describe what the assistant can help with. |
| `get_capabilities_manifest` | `read` | — | — | Return the whole tool surface as machine-readable JSON. |
| `accept_candidate` | `write` | 2 | `candidate_id`, `importance`, `satisfaction` | Accept a proposed outcome, creating exactly one Outcome. |
| `reject_candidate` | `write` | 2 | `candidate_id`, `reason` | Reject a proposed outcome; the reason is required and kept. |
| `merge_candidate` | `write` | 2 | `candidate_id`, `merged_into` | Fold a proposed outcome into an existing Outcome; creates none. |
| `suggest_duplicate_candidates` | `read` | 2 | — | Suggest groups of proposed candidates that look like the same need. Read-only. |
| `merge_candidates` | `write` | 2 | `target_id`, `merged_ids` | Absorb proposed candidates' quotes as evidence on one accepted outcome. |
| `get_outcome_score` | `read` | 4 | `outcome_id` | Read an outcome's scores as a sample; an unscored outcome reports nothing yet. |
| `get_brief` | `read` | — | `subject_id` | Render the brief for a subject; every figure carries its basis. |
| `track_bet` | `write` | — | `decision_id`, `statement`, `metric` | Track a bet under a decision, with the metric that would move. |
| `get_measurement` | `read` | — | `bet_id` | Read what a bet measured; an unmeasured bet reports nothing yet. |
| `measure_bet` | `read` | 6 | `bet_id` | Measure a bet against its stored baseline and target, with the disproof verdicts. |
| `list_signals` | `read` | — | — | List recorded signals, newest first, one page at a time. |
| `mark_signal_read` | `write` | — | `signal_id` | Mark a signal as read so it stops counting toward the unread badge. |
| `dismiss_signal` | `write` | — | `signal_id` | Dismiss a signal; it stays recorded but leaves the feed. |
| `get_health` | `read` | — | — | Check that the ODI store is reachable. |
| `schedule_work` | `write` | — | `name`, `schedule_expression` | Schedule agent work with a cron or one-shot expression. |
| `get_scheduled_work` | `read` | — | `work_id` | Fetch one scheduled work item by id. |
| `list_scheduled_work` | `read` | — | — | List scheduled work, optionally for one Job or status. |
| `cancel_scheduled_work` | `write` | — | `work_id` | Cancel a scheduled work item. |
| `trigger_scheduled_work` | `write` | — | `work_id` | Dispatch a scheduled work item immediately. |
| `segment_market` | `write` | 5 | — | Cluster the scored outcomes into outcome-based segments. |
| `get_segments` | `read` | 5 | — | List the segments the market was divided into. |
| `propose_strategy` | `write` | 6 | — | Recommend the one innovation path the segments support. |
| `propose_outcome` | `write` | 2 | `evidence_id` | Propose a desired outcome mined from an evidence record. |
| `list_proposals` | `read` | 2 | — | List outcome proposals, optionally filtered by status. |
| `approve_proposal` | `write` | 2 | `proposal_id` | Approve a proposal and write it as an Outcome. |
| `reject_proposal` | `write` | 2 | `proposal_id` | Reject a proposal; nothing is written to the ODI store. |
| `link_outcome` | `write` | 6 | `outcome_id`, `field`, `text` | Link an Outcome to the V2MOM method or measure it advances. |
| `unlink_outcome` | `write` | 6 | `outcome_id`, `field`, `key` | Remove an Outcome's link to a method or measure. |
| `get_outcome_alignments` | `read` | 6 | — | Read how each Outcome lines up with the V2MOM. |
| `get_traceability_report` | `read` | 6 | — | Report which outcomes trace to a method and which do not. |
| `open_study` | `write` | — | `job_id`, `name`, `wave` | Open a named study pass over a Job at a given wave number. |
| `list_studies` | `read` | — | — | List the studies opened for a Job. |
| `list_study_usage` | `read` | — | `study_id` |  |
| `links_add` | `write` | — | `source_type`, `source_id`, `target_type`, `target_id`, `relationship_type` | Create a typed link between two agentic-odi entities. |
| `links_list` | `read` | — | — | List links, optionally filtered by source, target, or relationship type. |
| `links_remove` | `write` | — | `link_id` | Remove a link by ID. |
| `links_traverse` | `read` | — | `source_type`, `source_id` | List the links touching one entity, naming the other endpoint on each row. |
| `links_suggest` | `read` | — | `source_type`, `source_id` | Propose the most likely typed links for one entity, ranked by lexical overlap. |
| `add_theme` | `write` | 2 | `name` | Name a group of related outcomes, scoped to one Job or the workspace. |
| `rename_theme` | `write` | 2 | `theme_id` | Rename a theme, edit its description or ordinal, or move it under another parent. |
| `delete_theme` | `destructive` | 2 | `theme_id` | Delete a theme; its children move up and outcomes keep their other memberships. |
| `list_themes` | `read` | 2 | — | List themes for a job, plus workspace themes that span jobs. |
| `get_theme_rollup` | `read` | 2 | `theme_id` |  |
| `list_theme_rollups` | `read` | 2 | — |  |
| `assign_theme` | `write` | 2 | `outcome_ids`, `theme_id` | File outcomes under a theme; the whole call is refused if any outcome is unknown. |
| `unassign_theme` | `write` | 2 | `outcome_ids`, `theme_id` | Remove a theme from outcomes; their other memberships stay. |
| `search_outcomes` | `read` | 2 | — |  |

<!-- END GENERATED TOOLS -->

## Versions

Two versions bound an integration. Read both before you rely on a shape.

| Surface | Value | Where it comes from |
| ------- | ----- | ------------------- |
| Package version | `0.14.0` | The workspace's `pyproject.toml` files; `scripts/check_version_parity.py` fails if they drift. |
| Store schema version | `1` | `agentic_odi_core.intent_store.CURRENT_SCHEMA_VERSION`; recorded in the store file's `PRAGMA user_version`. |
| MCP protocol version | `2026-07-28` | The `mcp` package's `LATEST_PROTOCOL_VERSION`; negotiated by the client at connect time. |

The store refuses to open a database stamped **newer** than it understands and
names the upgrade command; run `agentic-odi store` to print the version of your
own store. An integration that persists ids should re-read the schema version
after an upgrade rather than caching it.
