# Round 72 — Factory queue discards author type: bot merges counted as human

## The flaw

Both `classify_provenance` call sites in `scripts/factory_queue.py`
hardcode `pr_user_type="User"`:

- open-PR ranking (`rank_pr_actions`, line 222): `PRCandidate` doesn't even
  carry the author type — `parse_candidates` extracts only `login`
  (line 127) from the `author` object.
- velocity telemetry (`compute_velocity`, line 330): reads `login` from the
  merged-PR payload and fabricates `"User"`.

`pr_provenance.classify` treats `pr_user_type == "Bot"` as a first-class
agent signal (line 89), but the factory queue never supplies it. Reproduced
first-hand on `origin/main`: a merged PR by `github-actions` with
`type: "Bot"` (login carries no agent token, branch `feat/x`) →
`compute_velocity` reports `by_vendor: {'👤 human': 1}`. Bot merges are
counted as human velocity in the maintainer queue; agent attribution and
cost telemetry are understated exactly where the payload knew better.

## Root cause

The factory layer was written against the repo's usual shape (owner
account, type `User`, agent signal in branch/commits) and hardcoded that
shape instead of passing the payload's author type through. When `gh`
payloads carry `author.type`, it is dropped at parse time (`PRCandidate`
has no field) or ignored at classify time (velocity).

## Decision

Pass the real author type through at both sites:

1. `PRCandidate` gains `author_type: str = "User"` (default preserves the
   single construction site and all test builders); `parse_candidates`
   reads `author.type` when it is a string, else `"User"`.
2. `rank_pr_actions` passes `pr_user_type=pr.author_type`.
3. `compute_velocity` reads `author.type` from the merged payload
   (fallback `"User"` when absent/non-string) and passes it through.

Fallback preserves current behavior for payloads without a type (offline
fixtures), and login/branch/commit signals are untouched.

## Non-goals

- No change to `pr_provenance.classify` rules or token sets.
- No fetching of commit identities for velocity (still `[]`); type
  passthrough only.
- Scout candidate screened out: one-sided-sample advisory silence
  (`evaluation.advisory_for`) is documented intent (`evaluation.py:208` —
  unknown count → `None`, classifier reports `none`) and its classifier
  half is Round 3 / PR #1450's diff; not re-litigated here.

## Reuse

- `pr_provenance.classify`'s existing `Bot` rung — supply its missing input.
- `author_obj` dict handling already in `parse_candidates`/`compute_velocity`.
- Screened rounds 1–71: round 65 fixed branch-head tokens in
  `pr_provenance.py` itself; the factory call sites discarding `type`
  are a distinct site.
