# Round 62 — PR triage label precedence fails open: lowest risk / smallest size wins

## The flaw

`scripts/pr_triage.py` is the shift-left gate: an AI-authored PR is vetted
(`ready for human review`) only when it is low-risk and not XL
(module docstring, lines 9–15). It reads facts from the PR's label set via
`extract_facts` (lines 161–177):

```python
for tier in (LOW_TIER, MEDIUM_TIER, HIGH_TIER):
    if tier in labels:
        risk_tier = tier
        break
for size_candidate in SIZE_LABELS:  # XS, S, M, L, XL ascending
    if size_candidate in labels:
        size_label = size_candidate
        break
```

Both loops take the **first** (least severe) match. A PR carrying several
tier/size labels — stale labels from earlier scoring runs, a re-run that
added `danger zone` without removing `safe to merge`, manual label edits —
extracts the *most permissive* reading:

Verified first-hand on `origin/main` (40aa5cdd9): labels
`{🤖 agent, safe to merge, danger zone, size/XS, size/XL}` →
`extract_facts` returns low risk + XS size → `triage()` returns
`gate=True, review_label=None, "AI-authored low risk; automated vet complete"`.
A danger-zone XL agent PR is waved through as vetted. The existing test
even encodes the bug as design (`test_pr_triage.py:124-128`:
"the first in low/medium/high order wins" → `safe to merge`).

The same fail-open shape exists in the second consumer:
`factory_queue._pick_size` (lines 153–157) iterates XS→XL first-match,
while its sibling `_pick_risk` (lines 160–167) already does fail-safe
HIGH-first — the correct precedent sitting in the same file. And the
deployed workflow (`.github/workflows/pr-risk.yml:229-231`) collapses
each label class with `head -n 1` over gh's label order, so the Python
gate receives whichever label the API lists first per class.

Screened: no round 1–61 branch touched `pr_triage.py`/`factory_queue.py`
pickers (round 38 touched `pr_ai_merge.py` gates, a sibling label system
with its own documented thresholds).

## Root cause

Precedence was defined by iteration order over ascending-severity tuples
— convenient for "find the label" — without considering that triage is a
*safety gate*: when labels conflict, the conservative reading must win.
Label sets are not guaranteed singleton (stale labels accumulate across
re-runs; removing owned labels happens only on the triage path itself),
so first-match-lowest systematically prefers the stale permissive label
over the fresh restrictive one. The factory queue's `_pick_risk` shows
the intended semantics (HIGH first) existed in-repo; `_pick_size` and
`extract_facts` simply never got the same treatment.

## Why it matters

The gate's entire purpose is that a human never reads an unvetted AI PR:
high-risk and XL AI PRs must route to deep-dive/reviewer labels and stay
ungated. Fail-open precedence defeats exactly those cases silently —
the dangerous PRs are precisely the ones most likely to carry a stale
`safe to merge` or `size/XS` from an earlier scoring pass. A gate that
reads the most permissive label present is a gate that approves anything
that was ever once small/safe.

## Decision

Fail-safe maximum precedence at every label-selection site:

1. **`pr_triage.extract_facts`**: risk iterates HIGH → MEDIUM → LOW
   (mirroring `factory_queue._pick_risk`); size iterates XL → XS
   (reversed `SIZE_LABELS`). Author precedence is already fail-safe
   (agent wins over human when both present) and stays.
2. **`factory_queue._pick_size`**: iterate XL → XS (largest present
   wins), keeping the `size/M` default when no size label exists —
   mirroring its own `_pick_risk`.
3. **Workflow jq collapse** (`.github/workflows/pr-risk.yml`): select by
   precedence instead of `head -n 1` — danger zone > needs a look >
   safe to merge; size/XL > … > size/XS; agent > human. Prepared as a
   separate commit; if the pushing credential lacks workflow scope it is
   recorded in the PR body for a maintainer push (rounds 4/7 precedent),
   while the Python fix lands the gate semantics for every direct
   `pr_triage.py --labels` caller immediately.

Singleton label sets (the normal case) are byte-identical: exactly one
candidate matches under either order.

## Non-goals

- No change to triage decision logic (`triage()` thresholds), label
  taxonomies, or owned-label cleanup.
- No dedup/cleanup of stale labels themselves (other jobs own label
  lifecycle; precedence makes stale permissive labels harmless).
- No change to workflow structure beyond the three selection lines.

## Reuse

- `factory_queue._pick_risk`'s HIGH-first fail-safe pattern — applied to
  its sibling `_pick_size` and to `extract_facts`, same file/family.
- `SIZE_LABELS` ascending tuple reversed at the selection site (single
  ordering definition, two directions of traversal).
- Existing triage/factory-queue test pins updated only where they
  encoded first-match-lowest (the pick-highest test is renamed to state
  the fail-safe contract).
- No new dependency; provenance n/a.
