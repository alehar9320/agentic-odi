# Round 3 design: a missing sample-count dimension cannot classify as measured

**Status:** approved by the round directive (next queued flaw from the
Round 1 audit). Fresh branch from `origin/main`; PRs #1448/#1449 screened
and avoided.

## Screening

PR #1448 (7 files): Stage 6 strategy gate. PR #1449 (4 files): rejected
`update_outcome` ordering in `services.py` + `test_trust_service.py`.
Round 3 touches `trust.classify_confidence` and `test_trust_seams.py` —
neither file was changed by rounds 1–2.

## The flaw

`classify_confidence` (`trust.py:218-234`) documents its contract as
"none for an estimate, an unknown count or no score" and "the weakest
dimension bounds the class". The implementation collects only the counts
that are present:

```python
counts = [c for c in (outcome.importance_n, outcome.satisfaction_n) if c is not None]
if not counts:
    return "none"
smallest = min(counts)
```

An absent dimension is therefore *ignored*, not treated as weakest. A
survey-labelled outcome with `importance_n=40, satisfaction_n=None`
classifies `"measured"` (and `n_advisory` in `evaluation.py:235-244`
likewise sees only the known 40 and stays silent), even though no
satisfaction sample was ever recorded. `evaluation.py:208-210` explicitly
relies on the classifier here: an unknown count produces no advisory
"because the confidence classifier already reports those as none" — false
today for the asymmetric case.

Downstream, `rank_outcomes_for_job` (`services.py:721,745`) and
`rank_outcomes_honestly` (`trust.py:376`) section by this class, so a
self-labelled outcome with one missing count outranks genuine thin survey
evidence in the measured section — the "unmeasured estimates outrank
measured outcomes" failure `CONSTITUTION.md:29` forbids. A genuine survey
import always writes both counts equal (`services.py` import path sets
paired counts), so an asymmetric pair is never legitimate survey evidence;
reachable via MCP/CLI `add_outcome`/`update_outcome`, which accept
`importance_n`, `satisfaction_n` and `score_method` independently.

Refutation checked: "provenance counts are caller-asserted; a trusted
caller may know only one dimension" — even so, *unknown* must not be
counted as *large*. The classifier's own docstring and the
unknown-never-becomes-fact convention (`trust.py:307-315`) both say an
absent count is `none`, and the existing pin
`test_the_weakest_dimension_bounds_the_class` only exercises the
both-present case.

Reproduced on `origin/main`: `survey, importance_n=40, satisfaction_n=None`
→ `"measured"`, advisory `None`; symmetric case likewise; `40/2` → `"thin"`
(correct); `40/40` → `"measured"` (correct).

## Decision

**An unknown dimension bounds the class to `none`.** In
`classify_confidence`, after the existing estimate/no-score guard, return
`"none"` when either count is `None`; otherwise keep the existing
weakest-dimension threshold logic unchanged. This restores the documented
contract for asymmetric pairs, makes `evaluation.py`'s reliance true
again, and needs no change to `n_advisory` (a known small dimension may
still warn; an unknown dimension simply never manufactures a number).

## Reuses

```text
Reuses: classify_confidence's existing threshold logic and MEASURED_SAMPLE_THRESHOLD (trust.py:86,218-234)
Near-duplicates considered: n_advisory/advisory_for (evaluation.py:199-261) — deliberately unchanged; it warns from known counts and must not fabricate n=0 for unknown ones
New code and why: none — no new source file
Provenance: n/a — nothing copied
```

## Non-goals

- Forcing paired counts at write time (MCP/CLI `add_outcome`/`update_outcome`
  accepting independent counts): a recorded asymmetric outcome stays
  storable; it simply can no longer claim measured/thin confidence.
  Write-side policy is a separate round candidate.
- Changing `n_advisory` behaviour for the asymmetric case.
- Queued later rounds: MCP token startup order, REST connector SSRF,
  marketplace slug collision, CLI update authenticity.

## Verification

Red-first tests in `packages/core/tests/test_trust_seams.py` (both
asymmetric directions → `none`; honest ranking places an asymmetric
outcome with the none group), then core suite, `verify.py --changed`, and
`--default` before ready-for-review.
