# Round 147 — `list_solutions` silently mis-slices on negative limit/offset

## The flaw

`ODIService.list_solutions`
(`packages/core/src/agentic_odi_core/services.py:1894-1922`) hand-rolls its
pagination after filtering and sorting:

```python
solutions.sort(key=lambda solution: solution.created_at, reverse=True)
if offset:
    solutions = solutions[offset:]
if limit is not None:
    solutions = solutions[:limit]
return solutions
```

Negative values degenerate silently instead of being rejected, verified
first-hand on `origin/main`:

```
5 solutions seeded (S0..S4, newest first S4..S0)
list_solutions(offset=-1) -> ['S0']                    (last item, not an error)
list_solutions(limit=-1)  -> ['S4', 'S3', 'S2', 'S1']  (drops the last, not an error)
list_solutions(limit=0)   -> []                        (correct only by accident)
```

`list_solutions` is the primary agent-facing listing surface (exposed as
the MCP `list_solutions` tool with plain `int` params, `mcp_server.py:1669`,
no constraint), so an agent paging solutions with a negative offset/limit
harvests wrong subsets with no error — while every repository list method
goes through the shared validated `page()` helper (`repository.py:81-92`),
which raises `ValueError` for negative limit/offset with the messages
"limit must be >= 0" / "offset must be >= 0". Same silent-wrong-result
class R139 closed for `list_messages`; this service method never got the
guard.

Screening: token search (`list_solutions`) across all 146 prior round
branch diffs — no hits. R139 touched only `list_messages` in the two
repositories, a distinct function in different files.

## Root cause

Hand-rolled slicing reimplements `page()` without its validation: negative
offset negates into a tail slice (`solutions[-1:]`), negative limit drops
from the end (`solutions[:-1]`), and the `if offset:` guard makes
`offset=-1` truthy-but-wrong rather than rejected. The validated helper
exists in the same codebase and every repository list already uses it;
this service method is the one call site that bypasses it.

## Decision

Reuse the validated helper at the service seam — one line:

- Replace the manual `offset`/`limit` slicing in `list_solutions` with
  `return page(solutions, limit, offset)`, importing `page` from
  `agentic_odi_core.repository` alongside the existing repository imports.
- Semantics preserved for every valid call: filtering (status, job-outcome
  narrowing), newest-first sort, and positive/zero paging are identical
  (`page()` slices `items[offset:]` then `[:limit]`, with `limit=0` → `[]`).
- Negative limit/offset now raise `ValueError` with `page()`'s exact
  messages; the MCP tool already catches `(OdiError, ValueError)` and
  renders `_fail(...)`, so the agent-facing surface gains the same clean
  rejection every other list tool has, with no MCP-side change.

## Atomic steps

1. RED pins in `packages/core/tests/test_service.py`: negative limit and
   negative offset raise `ValueError` matching `page()`'s messages;
   `limit=0` returns `[]`; valid limit/offset windows unchanged. Confirm
   silent mis-slicing first.
2. GREEN in `services.py`: import `page`; replace the manual slicing in
   `list_solutions` with `return page(solutions, limit, offset)`.
3. Run service suite (+ MCP-adjacent suites the changed file touches) +
   `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The repositories' shared validated `page()` helper — the exact seam every
other list method already uses. No new validation logic invented.
