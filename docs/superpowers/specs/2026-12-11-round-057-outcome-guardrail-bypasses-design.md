# Round 57 — outcome guardrail defeated by punctuation/plurals; `update_outcome` accepts blank claim-check answers as `verified`

## The flaw

The ODI statement guardrail — no solution-shaped outcomes, scores carry
honest provenance — is enforced in `evaluation.py`/`services.py`, and both
halves have bypasses verified first-hand on `origin/main` (40aa5cdd9):

1. **Solution-noun detection requires space-surrounded exact singulars.**
   Rule 8 (`evaluation.py:425`) is
   `[noun for noun in _SOLUTION_NOUNS if f" {noun} " in padded]` over
   `padded = f" {lowered} "`. Ordinary punctuation and pluralization walk
   straight through:
   - `"…review the dashboard, when…"` → **valid** (comma defeats `" dashboard "`)
   - `"…review the dashboards when…"` → **valid** (plural defeats it)
   - `"…review the dashboard when…"` → refused (control)
   Scout also verified `dashboard.` (sentence-final) and hyphenated
   `dashboard-driven workflows` pass. This is the *core* integrity rule
   (plan/seam: outcomes name customer problems, not features), reachable
   on every write path — `add_outcome`, `update_outcome` (via
   `require_outcome_statement`), extraction, and proposal approval all
   funnel through `evaluate_outcome_statement` — with completely ordinary
   agent-generated punctuation.

2. **`update_outcome` never validates the claim check.**
   `add_outcome` calls `require_claim_check` (`services.py:1112`), which
   refuses blank answers (`"An answer cannot be blank."`). `update_outcome`
   (`services.py:618-677`) validates the statement and ranges and the
   estimate/sample rule, but passes `updates` (including any
   `claim_check`) straight to the repository. Verified:
   `update_outcome(id, {"claim_check": {"asked": ["How often?"], "answers": ["   "]}})`
   **persists**, and because `ClaimCheck.verified` is simply
   `bool(self.answers)` (`models.py:241-243`), the outcome now carries
   `verified == True` provenance fabricated from whitespace — while the
   identical payload via `add_outcome` is refused. MCP/REST update
   whitelists don't expose `claim_check` today, so reachability is the
   public service API (CLI backend update paths, integrators, tests);
   the invariant hole is in the service both share.

3. **Same blank-answer hole in `assert_asked_before_scoring`**
   (`evaluation.py:607-611`): `answer.strip().casefold() in turn.text`
   is always true for a blank answer (`"" in anything`), so a blank
   recorded answer "appears in" every customer turn. Currently
   test-harness-only reachability (prior scout refuted a production
   caller), but it is the same guardrail function the fix touches, and
   leaving a known-vacuous check in it invites the next caller to trust it.

Screened: no round 1–56 branch touched these guardrail sites (round 48
touched proposal *creation* idempotency, not statement/claim validation;
round 24 touched update *error typing*, not claim-check validation).

## Root cause

Two instances of the same pattern — a guard written against the happy
shape of its input instead of its adversarial/ordinary variants:

- The noun check pattern-matches the *rendered* sentence shape
  (space-surrounded singular) rather than the *word* (word-boundary
  token), so token-adjacent punctuation — the most common thing in real
  sentences — defeats it. The module already has the correct idiom
  elsewhere: `_find_unit_of_measure` (`evaluation.py:277-291`) scans with
  word-boundary regexes.
- Claim-check validation was wired into the *create* path only, on the
  implicit assumption that updates are trusted partials. But update is a
  second write path to the same record with the same provenance field;
  `verified` then amplifies the hole by deriving truth from mere list
  non-emptiness, whitespace included.

## Why it matters

These guardrails are the product's core integrity claim: outcomes are
customer problems (not solutions), and scores carry honest provenance
("verified" means a person answered). Both are bypassable with ordinary
text — no attacker needed, just an LLM writing natural punctuation or an
integrator updating a claim check. Persisted results are indistinguishable
from legitimately verified, solution-free outcomes in every downstream
surface (landscape, briefs, confidence).

## Decision

Close all three holes at their existing sites, with the module's own
idioms:

1. **Word-boundary solution-noun regex** in `evaluate_outcome_statement`:
   precompiled per-noun patterns `\b{noun}(?:s|es)?\b` searched in
   `lowered`, mirroring `_find_unit_of_measure`'s boundary scanning.
   Punctuation, plurals, and hyphenated compounds now match; substrings
   inside larger words (`dashboarding`? — `\b` after optional suffix
   requires a boundary, so `dashboardsx` does not match) stay clean.
2. **`update_outcome` validates the merged claim check** exactly like
   `add_outcome`: resolve `updates.get("claim_check", existing.claim_check)`,
   pass through `require_claim_check`, and write the normalized result
   back into `updates` (only when a claim check is present/absent-as-
   before semantics are preserved: `None` stays legal and untouched).
   Blank answers, answers-without-questions, and reason-less skips are
   refused on update with the identical `ClaimCheckError` messages.
3. **Defense in depth at the derivation**: `ClaimCheck.verified` becomes
   `any(answer.strip() for answer in self.answers)`, so even a legacy or
   direct-model-constructed check cannot read verified from whitespace;
   and `assert_asked_before_scoring` refuses a blank recorded answer
   explicitly before the substring test.

## Non-goals

- No change to the solution-noun list, vague terms, direction/unit/context
  rules, or statement thresholds.
- No claim-check validation on paths that don't write outcomes; no new
  fields on `ClaimCheck`/`Outcome`.
- MCP/REST whitelists unchanged (they don't expose `claim_check` today;
  the service fix protects every current and future caller).

## Reuse

- `_find_unit_of_measure`'s word-boundary regex idiom in the same module
  (`evaluation.py:277-291`).
- `require_claim_check` itself — the update path now calls the existing
  validator the create path uses, with identical error messages.
- `ClaimCheck.verified` computed-field shape (unchanged API, stricter
  derivation).
- Existing evaluation/service test pins as regression base.
- No new dependency; provenance n/a.
