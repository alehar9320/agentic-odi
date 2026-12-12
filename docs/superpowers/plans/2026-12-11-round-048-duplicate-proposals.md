# Round 48 (duplicate proposals on re-ingest) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** Re-proposing from the same (deduped) evidence returns the existing `PROPOSED` proposal instead of minting a duplicate (single + batch paths), and `EvidenceDraft.discriminator` derives from stable raw source fields with `record.id` only as fallback.

**Architecture:** `_proposed_for_evidence(evidence_id)` helper in `ODIService` (status-filtered repo listing) consulted by both propose paths; `_draft_from_record` computes discriminator from raw `uri`/`url`/`html_url`/`link` before falling back to `record.id`.

**Tech Stack:** Python 3.10+, pytest (`packages/core/tests/test_outcome_mapping.py` or the propose suite that exists, `packages/connectors/tests/test_mapping.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-048-duplicate-proposals-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–47 hunks (verified: no round branch touched the propose/dedup paths; round 23 touched mapping routing, not ingest identity).
- Reuse ladder: `add_evidence` return-existing dedup pattern; status-filtered `list_proposals`; mapper's existing raw-field chain. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (2 proposals / 2 outcomes reproduced).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- `propose_outcome_from_evidence` twice on same evidence → same proposal id; repo holds exactly 1 proposal; approving the returned proposal twice still refuses the second approval (existing status gate) → exactly 1 outcome.
- `propose_outcomes_from_batch([ev, ev])` → 1 stored proposal (returned list may repeat the existing proposal).
- After rejection, a fresh propose creates a new proposal (only PROPOSED dedupes).
- Draft from record with raw `uri` → discriminator is the uri; without stable fields → falls back to `record.id` (existing pins green).

---

### Task 1: RED tests (propose idempotency + discriminator)

**Files:**
- Modify: the suite covering `propose_outcome_from_evidence` (locate via grep; likely `test_outcome_mapping.py` or service tests), `packages/connectors/tests/test_mapping.py`

**Interfaces:**
- Consumes: `ODIService.propose_outcome_from_evidence/propose_outcomes_from_batch`, `drafts_from_batch`.
- Produces: failing pins for duplicate-on-reingest and unstable discriminator.

- [ ] **Step 1: Write the failing tests**

```python
def test_reproposing_the_same_evidence_returns_the_existing_proposal(...):
    first = svc.propose_outcome_from_evidence(evidence.id)
    second = svc.propose_outcome_from_evidence(evidence.id)
    assert second.id == first.id
    assert len(svc.list_proposals()) == 1

def test_draft_discriminator_uses_stable_source_fields(...):
    record = IngestRecord(..., raw={"uri": "resource://x/1"})
    draft = drafts_from_batch(IngestBatch(records=[record]))[0]
    assert draft.discriminator == "resource://x/1"
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest <propose suite> packages/connectors/tests/test_mapping.py -q`
Expected: FAIL — two distinct proposals; discriminator is the per-ingest uuid.

- [ ] **Step 3: Implement idempotent propose + stable discriminator**

`services.py`: `_proposed_for_evidence` helper; early-return existing in
both propose paths. `mapping.py`: discriminator from raw
`uri`/`url`/`html_url`/`link` (first non-empty string), else `record.id`.

- [ ] **Step 4: Run tests to verify they pass**

Run: both suites above. Expected: PASS (existing mapping/routing pins green).

- [ ] **Step 5: Commit**

```bash
git add packages/core/src/agentic_odi_core/services.py packages/connectors/src/agentic_odi_connectors/mapping.py <test files>
git commit -m "fix(core): re-proposing deduped evidence returns the existing proposal"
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
--head-ref origin/opencode/2026-12-11-round-048`; check `body-truth`;
update the draft PR from the plan commit.
