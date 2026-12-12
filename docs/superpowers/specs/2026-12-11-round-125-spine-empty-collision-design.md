# Round 125 — distinct punctuation-only statements collide into one extraction idempotency key

## The flaw

`normalise` (`packages/core/src/agentic_odi_core/spine_similarity.py:100-115`)
returns the constant `EMPTY_NORMALISED = "\x00empty"` for every input that
has no content after punctuation removal. The module's own contract
(lines 17-20) promises the opposite: "two different empty-normalising
statements never collide into one idempotency key." Verified first-hand on
`origin/main`:

```
normalise('!!!') == normalise('???') == '\x00empty'   -> is_same_statement True, keys collide
normalise('😀')  == normalise('🔥')  == '\x00empty'   -> collide
normalise('')    == normalise('   ') == '\x00empty'   -> collide
normalise('the time') != normalise('the cost')        (all-stopword fallback works)
normalise('the') != normalise('a')                     (all-stopword fallback works)
```

Extraction is idempotent on `(quote_id, normalised_statement)`
(`spine_extraction.py:179-185` skips any proposal whose key is already
seen), and duplicate merge groups by the same key. Two different
punctuation/symbol-only proposals from one quote therefore share one key:
the second is silently dropped and its rejected-proposal evidence record is
never written — data loss disguised as deduplication, in direct breach of
the documented guarantee. The all-stopword fallback (line 115) already
derives its result from the input text and stays distinct; only the
empty-after-stripping fallback is a constant.

Screening: `spine_similarity.py` is touched by zero of 124 prior round
branches (diff-screened). `EMPTY_NORMALISED` has no consumers outside this
module and its test pin.

## Root cause

The empty fallback returns a *constant* instead of a value derived from the
input. Every input whose comparable content strips to nothing — distinct
punctuation runs, distinct symbols, pure whitespace — maps to the same
marker, so the idempotency key cannot tell them apart. The information that
distinguishes them exists at the fallback point (the folded original text);
it is simply discarded.

## Decision

Derive the empty marker from the folded input, keeping the pipeline's own
normalization (NFKC + lowercase + whitespace collapse, punctuation kept):

- Extract the fold step from `_strip_punctuation` into `_fold` (behavior of
  `_strip_punctuation` on comparable text is unchanged).
- When the stripped text is empty, return
  `f"{EMPTY_NORMALISED}:{sha256(folded.encode()).hexdigest()}"` — a stable
  (process-independent) digest of the folded input. Identical inputs dedupe
  (re-extraction of the same quote yields the same key); distinct
  punctuation/symbol-only inputs get distinct keys; whitespace-only
  variants of the same punctuation (`"!!!"` vs `" !!! "`) still collide
  correctly, as do `""` vs `"   "` (both fold to empty — the same empty
  statement).
- `EMPTY_NORMALISED` stays exported as the marker prefix; comparable-text
  normalization (lowercase, punctuation removal, stopword removal, the
  all-stopword fallback) is byte-identical to today.

The existing pin `normalise("!!!") == EMPTY_NORMALISED`
(`test_spine_similarity.py:29-32`) pinned the collision itself and is
updated to the new contract, with the reason recorded there.

## Atomic steps

1. RED: update `test_normalise_empty_input_uses_marker` to the new contract
   (empty/whitespace share a marker-prefixed value; `"!!!"` differs from
   `""`) and add pins — `"!!!"` vs `"???"` distinct keys + not same
   statement; `"!!!"` vs `" !!! "` same; emoji-only distinct; identical
   repeats still dedupe. Confirm the distinctness pins fail first.
2. GREEN in `spine_similarity.py`: add `_fold`, derive `_strip_punctuation`
   from it, and return the digest-suffixed marker on the empty path.
3. Run similarity + spine extraction suites + `ruff check`/`ruff format`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The pipeline's own fold (steps 1-3 of the documented transformation) and
stdlib `hashlib` for a process-stable digest. No new dependency.
