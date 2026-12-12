# Round 37 (forget everything completeness) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `clear_memory` (Python) also deletes `brief` and `shares`; `LocalMemoryService.clearMemory` (TS) also deletes conversation rows — after forget, no brief, no resolvable share, no conversation remains on either store.

**Architecture:** Two `DELETE FROM` statements appended inside `StudioMemory.clear_memory`'s existing transaction; TS `clearMemory` calls existing `store.deleteConversation(id)` per listed conversation after clearing its turns. Tests pin full-inventory erasure on both sides.

**Tech Stack:** Python 3.10+ sqlite3, TypeScript, pytest (`apps/studio-api/tests/test_studio_memory.py`), vitest (`apps/studio/src/bff/memory/localMemoryService.test.ts`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-037-forget-everything-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–36 hunks (verified: no round branch touched `memory.py` clear path or `localMemoryService.ts`; round 34 touched BFF store restore, a different surface).
- Reuse ladder: existing clear transaction shape; existing TS `deleteConversation` primitive. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (brief/share survive clear; conversations survive TS clear).
- Sandbox `node_modules` stale for full Studio typecheck; single-file vitest is the evidence (CI fresh-installs). A gitignored `@mlc-ai/web-llm` stub may exist locally from round 34 — never commit it.

## Review Focus

- Python: after `clear_memory()`, `get_brief()` is `None`, `list_shares() == []`, `get_share_by_token_hash(...)` is `None`; existing conversation/observation pins green.
- TS: after `clearMemory()`, observations empty, turns empty, and `listConversations()` empty.
- `DELETE /memory` response shape unchanged (`{"ok": true}`).

---

### Task 1: RED tests (both suites)

**Files:**
- Modify: `apps/studio-api/tests/test_studio_memory.py`, `apps/studio/src/bff/memory/localMemoryService.test.ts`

**Interfaces:**
- Consumes: `StudioMemory.save_brief/create_share/clear_memory`, `LocalMemoryService.clearMemory`.
- Produces: failing full-inventory erasure pins.

- [ ] **Step 1: Write the failing tests**

Python (extend the clear test area):
```python
def test_clear_memory_also_forgets_brief_and_shares(memory):
    memory.save_brief({"product_name": "SecretProduct"})
    share = memory.create_share(token_hash="hash123", artifact_kind="brief",
                                artifact_id="brief", expires_at="2999-01-01T00:00:00Z")
    memory.clear_memory()
    assert memory.get_brief() is None
    assert memory.list_shares() == []
    assert memory.get_share_by_token_hash("hash123") is None
    assert memory.get_share(share.id) is None
```
TS: create a conversation through the service, `clearMemory()`, assert
`listConversations()` (service/store) is empty and observations empty.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/studio-api/tests/test_studio_memory.py -q` and
`cd apps/studio && npx vitest run src/bff/memory/localMemoryService.test.ts`
Expected: FAIL — brief/share survive; TS conversations survive.

- [ ] **Step 3: Implement complete clears**

`memory.py`: add `DELETE FROM brief` + `DELETE FROM shares` in
`clear_memory`. `localMemoryService.ts`: also `deleteConversation` each
listed conversation in `clearMemory`.

- [ ] **Step 4: Run tests to verify they pass**

Run: both suites above. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/studio-api/src/agentic_odi_studio_api/studio/memory.py apps/studio/src/bff/memory/localMemoryService.ts apps/studio-api/tests/test_studio_memory.py apps/studio/src/bff/memory/localMemoryService.test.ts
git commit -m "fix(studio): Forget everything also erases the brief, shares, and local conversations"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: targeted pytest + vitest (above); `uv run python scripts/verify.py --changed`,
then `--default` (clear `.mypy_cache` first if spurious errors appear;
report actual Studio typecheck outcome in this sandbox honestly).

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-037`; check `body-truth`;
update the draft PR from the plan commit.
