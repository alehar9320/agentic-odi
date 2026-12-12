# Round 150 — CI labeler ignores authoritative `review_decision`; superseded changes-requested blocks forever

## The flaw

`compute_ci_labels` (`scripts/ci_label.py:91-93`) decides "changes
requested" by scanning the raw review history:

```python
changes_requested = any(
    review.get("state") == "CHANGES_REQUESTED" for review in (facts.get("reviews") or [])
)
```

The workflow already computes GitHub's folded decision and passes it in —
`.github/workflows/ci-label.yml:162` requests `reviewDecision` from
`gh pr view` and `:174` maps it to `review_decision` in the facts JSON —
but the script never reads that key. Verified first-hand on `origin/main`:

```
facts: review_decision=APPROVED, reviews=[CHANGES_REQUESTED, APPROVED],
       one check IN_PROGRESS
compute_ci_labels(facts) -> set()          (expected {'ci-pending'})
```

The normal PR lifecycle — reviewer requests changes, author fixes,
reviewer approves — permanently strips `ci-pending`, so the label meant to
say "only CI stands between this and review" never appears on exactly the
PRs ready for it. GitHub's `reviewDecision` exists precisely for this
question: it is the folded current decision (latest decisive review wins,
dismissals and supersession accounted for), not a scan of history. The
workflow pays to fetch it; the script ignores it.

Screening: `scripts/ci_label.py` is touched by zero of 149 prior round
branches (diff-screened). No prior round changed review-state handling.

## Root cause

The labeler re-derives a folded state from raw history instead of trusting
the authoritative folded field it is already handed. Any-history scanning
is monotone — once `CHANGES_REQUESTED` appears anywhere it blocks forever —
whereas GitHub's decision is a current-state value that supersession
updates. The facts contract even allows the key (the test helper's
`labels()` already carries `review_decision: ""`), but no code path reads
it.

## Decision

Trust the folded decision when present, fall back to the scan when absent:

- In `compute_ci_labels`, when `facts.get("review_decision")` is truthy,
  `changes_requested = (review_decision == "CHANGES_REQUESTED")` — the
  folded current decision, exactly as the workflow computed it.
- When the key is absent/empty/`None` (direct callers, partial payloads),
  keep today's history scan unchanged — half-populated payloads still
  label conservatively, per the function's documented contract.
- Update the `--facts` help text to name `review_decision` among the keys.

No other label logic changes: draft/conflict/failure blocking, pending
detection, and the empty-outcomes guard are byte-identical.

## Atomic steps

1. RED pins in `tests/scripts/test_ci_label.py`: folded `APPROVED` with a
   superseded `CHANGES_REQUESTED` in history → `{LABEL}` while CI runs;
   folded `CHANGES_REQUESTED` after an approval in history → blocked;
   existing fallback pins (no folded key) unchanged. Confirm the
   superseded-blocks failure first.
2. GREEN in `scripts/ci_label.py`: prefer `review_decision` when truthy,
   else the existing scan; mention the key in `--facts` help.
3. Run ci-label suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

GitHub's folded `reviewDecision` the workflow already fetches — the
authoritative current-state field — with the existing scan retained as the
absent-key fallback. No new dependency, no workflow change.
