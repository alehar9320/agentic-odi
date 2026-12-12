# Round 88 — `assert_asked_before_scoring` hears blank and substring answers that were never said

## The flaw

The claim-check hearing loop (`evaluation.py:607-611`) decides an answer
was heard by raw substring containment:

```python
heard = any(
    turn.speaker == "customer" and answer.strip().casefold() in turn.text.casefold()
    for turn in transcript[:scored_at]
)
```

Reproduced first-hand on `origin/main` (3 agent questions, customer:
"Yesterday I checked the dashboard for fun.", then a scoring turn):

```
['']                    -> PASSED (heard)   # "" is in every string
[' ']                   -> PASSED (heard)   # stripped to "" -- same vacuity
['yes']                 -> PASSED (heard)   # "yes" ⊂ "Yesterday"
['checked the dashboard'] -> PASSED (heard) # legitimate phrase containment
```

The guard exists so an agent cannot answer its own questions and count
them (`"never answer your own question and count it"`). A blank recorded
answer vacuously "appears" in every customer turn, and a short answer
matches inside unrelated words — the guard certifies answers nobody gave.

## Root cause

Containment was implemented as substring search on the stripped answer.
Substring semantics are correct for multi-word verbatim phrases but
degenerate at the extremes: the empty string is a substring of
everything, and short answers match inside longer words. Identity of
"heard" needs token-level containment, not character-level.

## Decision

Token-sequence containment for the hearing check:

- Tokenize the answer and each pre-score customer turn into word tokens
  (casefolded alphanumeric sequences).
- An answer is heard iff its token sequence appears contiguously in a
  customer's tokens. Blank answers have no tokens and are never heard.
- Everything else (question counting, first-score-turn scoping, error
  type/message) unchanged; legitimate verbatim phrases still match.

This preserves the existing test corpus behavior (answers quoted from
customer turns) while closing the vacuous/substring holes.

## Non-goals

- No semantic/paraphrase matching (verbatim/token containment remains
  the contract, per the module docstring).
- No change to question counting or `MIN_QUESTIONS_BEFORE_SCORING`.
- Round 57's blank-answer handling in claim-check *verification*
  (`verified` computation) is untouched — this is the transcript
  hearing check, a distinct site.

## Reuse

- Existing error path/message (`ScoreBeforeQuestionsError` with the
  answer repr) — blank answers now reach it honestly.
- Tokenization idiom already used in this module's boundary-aware rules.
- Screened rounds 1–87 by diff: Round 57 touched claim-check blanks in
  verification, not this hearing loop; Round 85/87 touched other rules
  in the same file (distinct lines).
