# Round 64 — Superseded bucket fires on any merged-PR mention, not supersession

## The flaw

`scripts/pr_sweep.py::_is_superseded` (line 261–263):

```python
PR_REFERENCE = re.compile(r"#(\d+)")
...
return any(int(ref) in context.merged_numbers for ref in PR_REFERENCE.findall(pr.body))
```

Any `#<merged-number>` anywhere in the body buckets the PR
`green-superseded` — disposition in `bucket()`'s docstring: *"the body names
a merged pull request; close it"*. Reproduced first-hand on `origin/main`:
bodies "Follow-up to #1090 (merged yesterday); fixes its regression.",
"Reverts #1090.", "Depends on #1090, already merged.", and a changelog
listing merged PRs all bucket `green-superseded`. A sweep consumer acting on
that bucket closes live, needed PRs merely for citing merged work.

The fixtures show intended semantics: #1102/#1108 bodies say *"Superseded by
#1090, which already merged"* — an explicit supersession declaration. The
code never required one.

## Root cause

Detection pattern (`#(\d+)`) is far broader than the concept it feeds
(supersession). Mention ≠ supersession: follow-ups, reverts, dependencies,
and changelogs all cite merged PRs without being replaced by them.

## Decision

Require an explicit supersession declaration binding the reference:

- Verb forms: `superseded by`, `supersedes`, `replaced by`, `replaces`
  (case-insensitive), followed by `#N` or a `/pull/N` URL.
- Negated declarations ("Not superseded by #1090") do not count.
- The referenced number must still be in `merged_numbers` (unchanged).
- Mention-only bodies fall through: MERGEABLE → `green-mergeable`, else
  `needs-review` — the safe direction (review, don't auto-close).

## Non-goals

- No broadening to other phrasings ("obsoleted by", "made redundant by") —
  fixtures and runbook language use supersede/replace; expand only with
  evidence.
- Bucket precedence (draft > abandoned > stacked > superseded) unchanged.
- `PR_REFERENCE` had no consumers outside this module (grep-verified);
  replaced by `SUPERSEDED_REFERENCE`.

## Reuse

- Existing fixture language ("Superseded by #1090") as the pattern source;
  existing bucket tests extended, fixture expectations unchanged.
- Screened: rounds 1–63 diffs — no round touched `_is_superseded`
  (round 62 touched `factory_queue._pick_size`; round 63 same file,
  stale-claim regex — distinct sites).
