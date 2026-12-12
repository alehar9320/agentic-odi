# Round 153 — `list_candidates` silently ignores `interview_id` whenever `quote_id`/`job_id` is present (cross-interview leak)

## The flaw

Both adapters branch into the extracted-candidate path on
`quote_id or job_id` and never forward `interview_id`:

- CLI local backend `LocalBackend._list_candidates`
  (`apps/cli/src/agentic_odi_cli/backend.py:1088-1096`): the extracted
  branch calls `repo.list_extracted_candidates(quote_id=…, job_id=…,
  status=…, limit=…, offset=…)` — `interview_id` is dropped.
- MCP server `list_candidates`
  (`apps/mcp-server/src/agentic_odi_mcp_server/mcp_server.py:1605-1609`):
  identical branch, `interview_id` likewise not forwarded (the tool's
  plain-candidate path does pass it to `service.list_candidates`).

The repository filter itself cannot even express the constraint:
`Repository.list_extracted_candidates` (protocol
`repository.py:305-312`, in-memory `:848-863`, SQLite
`sqlite_repository.py:959-976`) accepts `quote_id`/`job_id`/`status`/
`limit`/`offset` — there is no `interview_id` parameter. Verified
first-hand on `origin/main` via the local backend with extracted
candidates in interviews IV-A and IV-B on the same job:

```
_list_candidates({'interview_id': 'IV-A', 'job_id': job.id})
  -> [('IV-A', 'q-a'), ('IV-B', 'q-b')]     (both interviews; IV-A scope ignored)
_list_candidates({'quote_id': 'q-a', 'interview_id': 'IV-B'})
  -> [('IV-A', 'q-a')]                      (contradictory filters return
                                             another interview's quote)
```

Silent wrong result with a privacy edge: an agent (or person) scoping
candidates to one participant's interview receives verbatim-quote
candidates from *other* participants, misattributed to the requested
interview — exactly the provenance confusion this product's spine is built
to prevent. Contradictory combinations should return nothing (all filters
conjunctive); instead they return positively wrong rows.

Screening: `backend.py` was touched by R004/R011 (MCP token hunks), R032
(backend fallback scoping), R136 (`_suggest_duplicate_candidates`
threshold translation) — grep of all four diffs for `list_candidates`: no
hits. `mcp_server.py` touched by R004/R010/R011 (token) and R049
(`links_traverse`) — no `list_candidates` hunks. Repository `interview_id`
hits in R024/R108 are `update_interview`/delete-cascade, not this filter.
No prior round changed this path.

## Root cause

The extracted-candidate branch in both adapters was written before
`interview_id` scoping existed on that tool path, and the underlying
repository query never grew the parameter — so the filter is silently
dropped at exactly the branch where extracted (verbatim-quote) candidates
are returned. The plain-candidate branch passes it correctly, which makes
the omission invisible unless `quote_id`/`job_id` is also present.

## Decision

Add the missing filter at the shared seam and forward it in both adapters:

- `Repository.list_extracted_candidates` (protocol, in-memory, and SQLite
  implementations) gains `interview_id: str | None = None`, applied
  conjunctively with the existing `quote_id`/`job_id`/`status` filters and
  before `page()` — mirroring the existing filter style exactly. The new
  parameter is appended after `offset` so no positional caller can break.
- CLI local backend `_list_candidates` passes
  `interview_id=args.get("interview_id")` in the extracted branch.
- MCP `list_candidates` passes `interview_id=interview_id` in its
  extracted branch.

Semantics preserved elsewhere: with no `quote_id`/`job_id`, both adapters
keep serving plain outcome candidates via `service.list_candidates`
(which already filters by interview); with `interview_id=None` the
extracted branch behaves byte-identically to today. Contradictory
combinations (quote from interview A + interview B scope) now naturally
return `[]` because every filter must match.

## Atomic steps

1. RED pins: repository-level `list_extracted_candidates(interview_id=…)`
   narrows to one interview on both backends; backend-adapter pin —
   `interview_id` + `job_id` returns only that interview's extracted rows,
   contradictory quote+interview returns `[]`. Confirm the leak first.
2. GREEN: `interview_id` parameter + filter in protocol/in-memory/SQLite;
   forward it in `backend.py` and `mcp_server.py` extracted branches.
3. Run repository + review/spine + backend/MCP candidate suites +
   `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The existing conjunctive filter pattern in both repository implementations
and the adapters' existing extracted-branch structure. No new query
semantics invented — the missing filter is added where its siblings live.
