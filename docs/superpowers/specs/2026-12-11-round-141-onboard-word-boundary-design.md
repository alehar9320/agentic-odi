# Round 141 — onboarding inference counts substrings — a medical-device page is detected, at confidence 1.0, as a devtools/API product for software developers

## The flaw

Both inference loops in `apps/cli/src/agentic_odi_cli/onboard.py` count
keywords with `str.count` substring matching and no word boundaries:
`_infer_from_text` (line 123, `lowered.count(keyword)`) and
`infer_baseline`'s domain scoring (line 144, `text.lower().count(keyword)`
weighted). Ordinary English routinely contains the short keywords (`api`,
`dev`, `pm`, `data`, `error`, …) inside unrelated words, so real product
pages get confidently mis-profiled. Verified first-hand on `origin/main`:

```
infer_baseline(PageSignals(
  title="Capital Device Ltd helps hospitals",
  meta_description="Medical device capital planning for hospital procurement teams"))
  -> scores: {'api': 4}                       # "api" inside "capital" x2, weighted x2
     focus: api | confidence: 1.0
     primary_user: Software developers       # "dev" inside "device"
     business_model: API usage-based
```

`confidence = min(score / 3, 1.0)` then saturates at 1.0, so
`fetch_signals`' low-confidence typed fallback is skipped — a hospital
medical-device company is onboarded as an API devtools product for
software developers, fully confidently, with no correction surface. The
control case (a genuine API/devtools page) scores identically, so the
signal carries no information at the top end either.

Screening: `onboard.py` (CLI) is touched by zero of 140 prior round
branches (diff-screened; the Studio TS onboarding files were touched by
other rounds, this module was not). No prior round changed keyword
matching.

## Root cause

Substring counting conflates *containing* a keyword with *saying* it.
`str.count("api")` matches inside "capital"/"rapid", `str.count("dev")`
inside "device"/"development", `str.count("pm")` inside longer words —
and because scores are raw counts, the longest ordinary words win. The
confidence formula then amplifies the accident to certainty instead of
discounting it.

## Decision

Count whole words in both loops, with optional plural — one shared helper
so the two loops cannot drift apart again:

- `_keyword_count(lowered, keyword)` =
  `len(re.findall(rf"\b{re.escape(keyword)}s?\b", lowered))` — whole-word
  matches only (`capital`/`device`/`development`/`rapid` no longer count),
  with an optional trailing plural `s` so genuine plurals still count
  (`developers` → `developer`, `APIs` → `api`; `devices` still cannot
  match `dev`).
- `_infer_from_text` and `infer_baseline`'s domain loop both call it;
  keyword maps, weights, thresholds, and the confidence formula are
  unchanged.
- Genuine keyword-rich pages score exactly as today (whole-word counts are
  the same numbers the substring counts produced for them); only
  substring accidents disappear, dropping the medical-device page to
  `scores == {}`, confidence 0.0 — which re-engages the existing
  low-confidence typed fallback instead of a confident fabrication.

## Atomic steps

1. RED pins in `apps/cli/tests/test_onboard.py`: the medical-device page
   above infers no focus/primary-user/business-model at confidence 0.0
   (pre-fix: api/1.0/Software developers); a genuine API/developer page
   still scores api/developer/platform with high confidence (plural
   `APIs`/`developers` counted). Confirm substring scores first.
2. GREEN in `onboard.py`: add `_keyword_count` helper; use it in both
   counting loops.
3. Run onboard suite + `ruff check`/`ruff format --check`.
4. `uv run python scripts/verify.py --changed`; document sandbox caveats honestly.
5. Finalize PR with generated `diff-summary`, `body-truth` OK, mark ready.

## Reuses

The existing keyword maps, weights, and confidence formula — only the
counting primitive changes, in one shared helper. `re` is already imported.
