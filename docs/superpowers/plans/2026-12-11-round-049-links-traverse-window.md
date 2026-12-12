# Round 49 (links_traverse newest window) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `links_traverse` returns the newest `limit` links overall: fetch each direction unbounded, then the existing newest-first sort and limit-break produce the answer.

**Architecture:** Remove `limit=limit` from both `repository.list_links` calls in `links_traverse` (`apps/mcp-server/.../mcp_server.py`); sort/truncate logic unchanged. Repository paging semantics untouched.

**Tech Stack:** Python 3.10+, pytest (`apps/mcp-server/tests/test_server_tools.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-049-links-traverse-window-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–48 hunks (verified: rounds 4/10/11 touched `mcp_server.py` token paths only; none touched traversal ordering).
- Reuse ladder: existing stable sort + limit-break loop; unbounded `list_links` mode both backends already support. No new dependency. Provenance: n/a.
- TDD: RED test watched failing first (oldest window returned).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- 6 outgoing links created in order, `limit=3` → newest three `out-5, out-4, out-3` in that order.
- Both-directions limit still bounds the whole answer (existing pin green).
- `links_list` insertion-order paging unchanged (existing pins green).

---

### Task 1: RED test in `test_server_tools.py`

**Files:**
- Modify: `apps/mcp-server/tests/test_server_tools.py` (after `test_links_traverse_bounds_both_directions_with_one_limit`)

**Interfaces:**
- Consumes: MCP `links_add`/`links_traverse` via `Client(mcp)`, existing `_add_link` helper.
- Produces: failing newest-window pin.

- [ ] **Step 1: Write the failing test**

```python
@pytest.mark.asyncio
async def test_links_traverse_returns_the_newest_window_not_the_oldest():
    async with Client(mcp) as client:
        for index in range(6):
            await _add_link(client, source_id="ev-1", target_id=f"out-{index}")
        res = await client.call_tool(
            "links_traverse",
            {"source_type": "evidence", "source_id": "ev-1", "limit": 3},
        )
        rows = json.loads(res.content[0].text)
    assert [row["entity_id"] for row in rows] == ["out-5", "out-4", "out-3"]
```

- [ ] **Step 2: Run test to verify it fails**

Run: `uv run pytest apps/mcp-server/tests/test_server_tools.py -q -k traverse`
Expected: FAIL — returns `['out-2', 'out-1', 'out-0']` (newest of the oldest three fetched).

- [ ] **Step 3: Implement fetch-all-then-sort**

`mcp_server.py` `links_traverse`: drop `limit=limit` from both
`list_links` calls; keep sort + limit-break unchanged; adjust the
adjacent comment/docstring if it references per-direction fetching.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest apps/mcp-server/tests/test_server_tools.py -q -k traverse`
Expected: PASS (all traverse pins green).

- [ ] **Step 5: Commit**

```bash
git add apps/mcp-server/src/agentic_odi_mcp_server/mcp_server.py apps/mcp-server/tests/test_server_tools.py
git commit -m "fix(mcp): links_traverse returns the newest window, not the oldest"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-049`; check `body-truth`;
update the draft PR from the plan commit.
