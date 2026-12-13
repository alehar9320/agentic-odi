# Round 156 — local evaluate_outcome reports a missing job as success

## Flaw

`LocalBackend._evaluate_outcome` (`apps/cli/src/agentic_odi_cli/backend.py`)
handles a missing `job_id` by returning a JSON string that embeds
`"error": job_not_found(job_id)` alongside the evaluation result. Every
other local handler raises `BackendError(job_not_found(...))`, and the MCP
`evaluate_outcome` tool answers through `_fail(JobNotFoundError(...))`,
which the CLI's remote path parses back into a `BackendError` (pinned by
`test_evaluate_outcome_job_error_surfaces_as_a_backend_error`).

Verified first-hand: `LocalBackend.call("evaluate_outcome", {...,
"job_id": "missing"})` returns a success-shaped JSON string with no
exception, while `get_outcomes` on the same missing job raises
`BackendError: Job not found: missing`. A CLI caller therefore sees exit 0
and a plausible-looking evaluation for a job that does not exist.

## Root cause

The handler was written to mirror the MCP tool's string-returning shape,
embedding the error as a field instead of using the local backend's own
failure channel (`BackendError`), which is how every sibling handler — and
the remote parser for the MCP shape — surfaces the same condition.

## Fix

Raise `BackendError(job_not_found(job_id))` from the missing-job branch,
identical to the sibling handlers. No change to the successful path
(evaluation JSON, `job_id`, `existing_outcomes`) or to the MCP tool.

## Verification

- Pin in `apps/cli/tests/test_backend.py`: local `evaluate_outcome` with a
  missing job raises `BackendError` matching `Job not found: missing`.
- `uv run python scripts/verify.py --changed`.

## Reuse

Reuse rung: existing pattern. `BackendError(job_not_found(...))` is the
established local-backend missing-job shape (dozens of sibling handlers);
the fix deletes the divergent inline error field rather than adding a new
mechanism.
