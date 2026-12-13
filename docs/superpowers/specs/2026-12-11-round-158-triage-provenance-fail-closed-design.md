# Round 158 — PR triage gate fails open on unknown author provenance

## Flaw

The triage gate decides whether a human may open a diff ("a human never
reads an unvetted AI PR"). Unknown author provenance is its one fail-open
path. Verified first-hand:

- `extract_facts({"safe to merge", "size/S"})` (no provenance label)
  returns `author_label="👤 human"`, and the decision grants
  `ready for human review` with reason "human-authored; the author is
  the vetter".
- `triage(author_label="", risk_tier="danger zone", size_label="size/XL")`
  gates `True` — empty/garbage author fast-paths as human before risk is
  examined.

Defensive handling of missing provenance: although `.github/workflows/pr-risk.yml`
orders `triage` after `needs: [labels, pr-risk]` (so the `labels` job
normally applies provenance before `triage` runs), `pr_triage.py` is a pure
CLI/module contract and the workflow's `jq` filter can still yield empty if
a provenance label was manually removed or omitted in a direct invocation.
When that happens, an unlabelled, possibly agent-authored PR at any risk tier
was granted the gate. Every other unknown in this module fails closed
(unknown risk tier → no gate); unknown author must too.

## Root cause

`extract_facts` defaults `author_label = HUMAN_LABEL` when neither
provenance label is present, and `triage()` treats *anything that is not
exactly the AI label* — including `""` and garbage — as human-vetted.

## Fix

Fail closed on unknown provenance, symmetric with unknown risk:

1. `extract_facts`: AI label → AI, else human label → human, else `""`
   (unknown). Both-present keeps the existing AI precedence.
2. `triage`: only the exact `HUMAN_LABEL` fast-paths the gate. An author
   label that is neither proven human nor proven agent returns
   `gate=False` with the `needs human review` label, before any risk
   logic. Proven-agent behaviour (all tiers/sizes) is unchanged.

## Verification

- Pins in `tests/scripts/test_pr_triage.py`: the defaults pin now expects
  an empty author label; unknown/empty provenance is never gated (even at
  danger-zone/XL); a no-provenance label set never adds the gate label;
  proven-human and proven-agent paths unchanged.
- `uv run python scripts/verify.py --changed`.

## Reuse

Reuse rung: existing pattern. The fix mirrors the module's own
unknown-risk fail-closed branch and reuses its reviewer label/reason
shape. No workflow change: the workflow's empty extraction now lands in
the fail-closed path instead of a fabricated human.
