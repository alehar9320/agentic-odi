# Round 85 — Outcome statement direction accepts glued prefixes (`Maximizefoo`, `Minimizex`)

## The flaw

Rule 1 of `evaluate_outcome_statement` (`evaluation.py:304`) detects the
leading direction by raw prefix:

```python
direction = next((value for value in _DIRECTIONS if lowered.startswith(value)), None)
```

No word boundary is required after `minimize`/`maximize`. Reproduced
first-hand on `origin/main`:

```
'Maximizefoo the number of users who activate…'  -> valid=True  direction=maximize
'Minimizex the time to publish…'                 -> valid=True  direction=minimize
'Minimizer the time to publish…'                 -> valid=True  direction=minimize
```

Statements that do not start with the word Minimize/Maximize pass the
direction rule (and, with the other rules satisfied, the whole ODI-format
gate in `add_outcome`/`update_outcome`/`require_claim_check` paths),
inheriting a direction they never stated.

## Root cause

Prefix matching was used where token matching was meant. Every other
lexical rule in this function was already migrated to word boundaries
(units via `\b<unit>\b`, solution nouns via `\b<noun>(s|es)?\b` in
Round 57); the direction rule — the first check a statement meets —
kept the raw `startswith`.

## Decision

Require a word boundary after the direction word:

```python
direction_match = re.match(r"(minimize|maximize)\b", lowered)
direction = direction_match.group(1) if direction_match else None
```

Space, punctuation, hyphen, or end-of-string after the direction word all
count as boundaries; a following letter/digit/underscore (`foo`, `x`,
`r`, `2`) does not. The statement is already stripped upstream, and no
downstream code slices by direction length, so the change is local to
detection.

## Non-goals

- No change to `_DIRECTIONS` contents or other rules (units, object of
  control, solution nouns — Round 57's territory, untouched).
- No acceptance of direction synonyms ("reduce", "increase") — the
  rubric's published vocabulary stays exactly Minimize/Maximize.

## Reuse

- The function's own established `\b…\b` idiom (units at line 287,
  solution nouns post-Round-57).
- Screened by diff: Round 57's branch changed solution-noun patterns and
  claim-check blank handling in this file but never the direction line
  (verified via `git diff` grep) — distinct site.
