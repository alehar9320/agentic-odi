# Round 63 — Stale-claim detection substring: `#12` matches `#123`

## The flaw

`scripts/factory_queue.py::find_stale_claims` (line 289) decides whether an
old in-progress issue still has an open PR by raw substring search:

```python
joined_bodies = "\n".join(open_pr_bodies)
...
if f"#{number}" in joined_bodies:
    continue
```

`"#12" in "... #123 ..."` is `True`, so issue #12 is silently treated as
claimed whenever any open PR body references #123, #1200, a hex colour
`#123456`, etc. Reproduced first-hand on `origin/main` (40aa5cdd9):
issues #12/#123 both >24h old, bodies `["closing #123"]` →
`find_stale_claims` returns `[]` — #12's stale claim never surfaces, so the
queue never prompts "release or reassign" for it.

## Root cause

Reference detection was implemented as text containment instead of token
parsing. Issue references are whole tokens (`#` + digits bounded by
non-word characters); substring search conflates prefix-sharing numbers.

## Decision

Parse referenced issue numbers once with a boundary regex and compare as
integers:

```python
_ISSUE_REF_RE = re.compile(r"(?<![\w#])#(\d+)(?!\w)")
referenced = {int(m) for m in _ISSUE_REF_RE.findall(joined_bodies)}
...
if number in referenced:
    continue
```

`#123`, `#1200`, `#123456` no longer match #12/#123; `(#12)`, `#12.`,
`fixes #12` still match exactly. `re` is stdlib; module is stdlib-only by
design (docstring), so no new dependency.

## Non-goals

- No bare-URL reference detection (`…/issues/12`) — not matched today,
  unchanged scope.
- No change to staleness age, scoring, or queue ranking.
- Distinct site from round 62's `_pick_size` in the same file (screened:
  round-62 diff touches pickers at lines 153–157 only).

## Reuse

- Stdlib `re` (new import in this stdlib-only module); token-set pattern
  mirrors other reference-parsing in `scripts/` (e.g. label/issue handling
  in `pr_sweep`/`factory_queue` claim paths).
- Existing `test_stale_claim_*` suite extended with boundary pins.
