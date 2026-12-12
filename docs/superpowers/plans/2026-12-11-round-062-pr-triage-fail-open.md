# Round 62 (pr_triage fail-open precedence) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:running-strong (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Label-selection precedence fails safe everywhere it is consumed: highest risk tier and largest size win in `pr_triage.extract_facts` and `factory_queue._pick_size` (workflow jq selection prepared separately — see Step 3 note on push scope).

**Architecture:** Reverse the two iteration orders (risk HIGH→MEDIUM→LOW; size XL→XS) in `scripts/pr_triage.py::extract_facts` and `scripts/factory_queue.py::_pick_size`; update the one test encoding first-match-lowest; workflow jq precedence commit attempted separately and documented if push scope blocks it.

**Tech Stack:** Python 3.10+, jq (workflow), pytest (`tests/scripts/test_pr_triage.py`, factory-queue suite).

**Spec:** `docs/superpowers/specs/2026-12-11-round-062-pr-triage-fail-open-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–61 hunks (verified: no round branch touched the picker sites; round 38 was `pr_ai_merge`, a sibling label system).
- Reuse ladder: `factory_queue._pick_risk` HIGH-first precedent for both pickers. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (danger-zone XL agent PR gates True).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.
- Workflow push scope: if `git push` rejects the workflow commit, land Python fix first and record the workflow change (hash + diff summary) in the PR body for a maintainer push — never force it into the Python commit.

## Review Focus

- `{agent, safe to merge, danger zone, size/XS, size/XL}` → facts = danger zone + size/XL → `triage().gate is False` with deep-dive label.
- Singleton labels unchanged (existing pins green except the one encoding low-wins, updated to fail-safe).
- `_pick_size` with `{size/XS, size/XL}` → `size/XL`; with none → `size/M` default unchanged.
- Author precedence (agent > human when both present) unchanged.

---

### Task 1: RED tests (triage + factory queue suites)

**Files:**
- Modify: `tests/scripts/test_pr_triage.py` (update `test_extract_facts_picks_highest_risk_tier_only` expectation; add size-precedence pin), factory-queue test module (locate `_pick_size` coverage)

**Interfaces:**
- Consumes: `pr_triage.extract_facts/triage`, `factory_queue._pick_size`.
- Produces: failing fail-open pins.

- [ ] **Step 1: Write the failing tests**

```python
def test_extract_facts_picks_the_highest_risk_tier_present():
    labels = {"safe to merge", "danger zone"}
    assert extract_facts(labels)["risk_tier"] == "danger zone"

def test_extract_facts_picks_the_largest_size_present():
    assert extract_facts({"size/XS", "size/XL"})["size_label"] == "size/XL"

def test_a_danger_zone_xl_agent_pr_is_not_vetted():
    facts = extract_facts({"🤖 agent", "safe to merge", "danger zone", "size/XS", "size/XL"})
    decision = triage(**facts)
    assert decision["gate"] is False
```
Factory: `_pick_size(frozenset({"size/XS", "size/XL"})) == "size/XL"`.

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest tests/scripts/test_pr_triage.py <factory suite> -q`
Expected: FAIL — low/XS win; danger-zone XL agent PR gates True.

- [ ] **Step 3: Implement fail-safe precedence (+ workflow jq separately)**

`pr_triage.py`: risk loop HIGH→MEDIUM→LOW; size loop reversed(SIZE_LABELS).
`factory_queue.py`: `_pick_size` reversed order, default unchanged.
Update the low-wins test to the fail-safe contract.
Workflow (separate commit, push attempted after): `.github/workflows/pr-risk.yml`
jq selections pick by precedence (danger>needs>safe; XL>…>XS; agent>human)
instead of `head -n 1`.

- [ ] **Step 4: Run tests to verify they pass**

Run: both suites above. Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/pr_triage.py scripts/factory_queue.py <test files>
git commit -m "fix(scripts): triage label precedence fails safe (highest risk, largest size)"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned (workflow commit separate if pushable).

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-062`; check `body-truth`;
update the draft PR from the plan commit. Disclose workflow-jq status
(landed / maintainer-push pending with commit hash) in the body.
