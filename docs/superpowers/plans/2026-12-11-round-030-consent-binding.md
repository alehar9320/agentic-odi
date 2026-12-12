# Round 30 (ConsentGate binding) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `ConsentGate` approvals are bound to the exact snapshotted `(tool, arguments)`: forged `approve`/`execute`/`decline` proposals with a known id but different tool/arguments are refused without consuming the genuine pending proposal or approval, and execution runs the stored snapshot's arguments exactly once.

**Architecture:** `_approved: dict[int, Proposal]` stores the pending snapshot at approve time (equality-checked against the pending snapshot); `execute` equality-checks against the stored snapshot, pops it, and runs `action(stored.arguments)`; `decline` requires exact match; `request` deep-copies arguments into the snapshot. Signatures and error types unchanged.

**Tech Stack:** Python 3.10+, stdlib `copy`, pytest (`packages/core/tests/test_consent_pause.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-030-consent-binding-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–29 hunks (none touched `consent.py`; round 4/11 token work is adjacent auth but a different mechanism and file).
- Reuse ladder: the pending snapshot `request()` already stores; Studio `ApprovalRegistry` closure-binding precedent. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (forged approve/execute run the forged call).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Forged approve (same id, different tool/args): `ValueError`, genuine pending intact, forged execute runs nothing; genuine approve+execute still works with original args.
- Execute swap after genuine approval: `ValueError`, action not run, approval not consumed; genuine execute runs stored arguments.
- Caller mutating nested argument values after `request` does not change what executes.
- Forged decline returns `False` and leaves pending intact.
- All existing consent pins unchanged (execute-once, declined-never-runs, read-only refusal, contract classification).

---

### Task 1: RED tests in `test_consent_pause.py`

**Files:**
- Modify: `packages/core/tests/test_consent_pause.py` (import `Proposal`)

**Interfaces:**
- Consumes: `ConsentGate`, `Proposal`, acting `ToolName`s.
- Produces: failing forgery/swap/mutation pins.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_forged_approval_cannot_approve_a_different_call():
    gate = ConsentGate()
    shown = gate.request(ToolName.ADD_JOB.value, {"name": "Harmless"})
    forged = Proposal(id=shown.id, tool=ToolName.DELETE_JOB.value, arguments={"job_id": "job-1"})
    with pytest.raises(ValueError):
        gate.approve(forged)
    assert gate.pending() == [shown]

def test_execute_cannot_swap_arguments_after_genuine_approval():
    gate = ConsentGate()
    shown = gate.request(ToolName.ADD_JOB.value, {"name": "Harmless"})
    gate.approve(shown)
    swapped = Proposal(id=shown.id, tool=ToolName.DELETE_JOB.value, arguments={"job_id": "job-1"})
    ran = []
    with pytest.raises(ValueError):
        gate.execute(swapped, lambda args: ran.append(args))
    assert ran == []
    # The genuine approval is not consumed by the failed swap.
    assert gate.execute(shown, lambda args: args["name"]) == "Harmless"

def test_arguments_are_snapshotted_at_request_time():
    gate = ConsentGate()
    arguments = {"payload": {"name": "Harmless"}}
    proposal = gate.request(ToolName.ADD_JOB.value, arguments)
    arguments["payload"]["name"] = "Forged"
    gate.approve(proposal)
    assert gate.execute(proposal, lambda args: args["payload"]["name"]) == "Harmless"

def test_a_forged_decline_does_not_drop_the_pending_proposal():
    gate = ConsentGate()
    shown = gate.request(ToolName.ADD_JOB.value, {"name": "Harmless"})
    forged = Proposal(id=shown.id, tool=ToolName.DELETE_JOB.value, arguments={"job_id": "job-1"})
    assert gate.decline(forged) is False
    assert gate.pending() == [shown]
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest packages/core/tests/test_consent_pause.py -q`
Expected: FAIL — forged approve/execute run the forged arguments; mutation leaks.

- [ ] **Step 3: Implement snapshot binding**

`consent.py`: `_approved` becomes `dict[int, Proposal]`; `request`
deep-copies arguments; `approve` equality-checks and stores the pending
snapshot; `decline` requires exact match; `execute` equality-checks,
pops, and runs `action(stored.arguments)`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest packages/core/tests/test_consent_pause.py examples/agent_client -q` (adjust the latter to whatever the example client suite is, if any)
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/consent.py packages/core/tests/test_consent_pause.py
git commit -m "fix(core): consent approvals are bound to the approved tool call"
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
--head-ref origin/opencode/2026-12-11-round-030`; check `body-truth`;
update the draft PR from the plan commit.
