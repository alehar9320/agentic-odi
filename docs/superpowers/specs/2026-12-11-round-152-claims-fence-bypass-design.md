# Round 152 — claims parser drops all sentences after a same-line code fence (trust-contract bypass)

## The flaw

`split_claims` (`apps/studio-api/.../studio/claims.py:416-420`) tracks
fenced state with a per-line toggle: a line whose stripped form starts with
```` ``` ```` flips `fenced` once and is skipped. A line that both opens
and closes a fence — the common one-line ```` ```json … ``` ```` example in
model replies — flips the toggle exactly once, so every sentence after it
is silently treated as inside a fence and vanishes: never stored, never
flagged `uncited`. Tilde fences (`~~~`) are not recognised at all and are
treated as prose claims. Verified first-hand on `origin/main`:

```
"First claim here.\n```inline code``` trailing prose.\nSecond claim here.\nThird claim here."
  -> [('First claim here.', 'uncited')]                      (2 claims silently lost)
"~~~python\nFake claim inside tilde fence.\n~~~\nReal claim here."
  -> [('~~~python', ...), ('Fake claim inside tilde fence.', ...),
      ('~~~', ...), ('Real claim here.', ...)]               (code treated as claims)
```

The claim contract's whole promise is "every declarative sentence carries
evidence or says so" (`chat.py` persists `split_claims` output as the
turn's validated claims). A model reply containing a one-line fenced
example — ordinary markdown — causes every subsequent sentence to bypass
validation entirely: a silent bypass of the evidence-citation trust
surface via ordinary formatting. A multi-line backtick fence works
correctly today (open/close on separate lines), which is why the existing
fence pin passes.

Screening: `claims.py` is touched by exactly one of 151 prior round
branches — R066, whose hunks remove argument-id remembering from
`EvidenceIndex.ingest` only. No diff to `split_claims`/`_mask_code`/fence
logic in any branch.

## Root cause

Fence state is derived from line starts with a single toggle per line,
while `_mask_code` (line 186) — the function that already finds fence
spans *anywhere* on a line for marker masking — is never consulted for
line classification. A same-line open+close toggles once instead of twice
(net state wrongly "inside"), lines after it are skipped, and `~~~`
delimiters match neither the toggle nor `_mask_code`, so tilde-fenced
code is read as prose.

## Decision

Derive fenced lines from fence spans, and teach the masker tilde fences —
one span definition shared by both:

- Add `_fence_spans(text)` returning the `(start, stop)` spans of
  triple-backtick and triple-tilde fenced blocks (delimiters included,
  unterminated fence runs to EOF — matching `_mask_code`'s existing
  semantics for backticks).
- `split_claims` skips any line intersecting a fence span (line-granularity
  preserved: a same-line fence line is skipped whole, including trailing
  prose on that line, exactly as multi-line fence lines are today). The
  line-start toggle is deleted. Inline code spans (single backtick) do not
  make a line fenced, so prose with inline code still yields claims with
  markers inside the span masked — unchanged.
- `_mask_code` learns `~~~` spans via the same span definition (fence
  branch generalised over either marker), so markers/terminators inside
  tilde fences are literal exactly as inside backtick fences.

## Atomic steps

1. RED pins in `apps/studio-api/tests/test_studio_claims.py` beside
   `test_a_marker_inside_a_fence_is_literal`: same-line fence → claims
   before and after survive, fence line itself yields none; tilde fence →
   only the real claim after it survives. Confirm stranded/literal-code
   claims first.
2. GREEN in `claims.py`: `_fence_spans` helper; `_mask_code` generalised
   to both markers; `split_claims` skips span-intersecting lines instead
   of toggling.
3. Run claims suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

`_mask_code`'s existing span-finding semantics (fences anywhere on a line,
unterminated runs to EOF), lifted into one shared span helper both
consumers use. No new dependency.
