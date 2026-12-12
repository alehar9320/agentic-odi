# Round 129 — `odi top` global ranking: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-129-top-global-ranking-design.md`

Reuses: `rank_outcomes_honestly`'s documented key (band-low basis, score
fallback, id tie-break) on the dict entries at the CLI seam. No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-129` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/cli/tests/test_trust_cli.py` — seed two jobs via
   the service (measured score 5.0 in job 1, measured score 19.0 in job 2),
   then:
   - `top --limit 1 --json` (all jobs) returns only the 19.0 outcome.
   - `top --limit 10 --json` orders measured `[19.0, 5.0]`.
   Run the new pins; confirm they fail (job-order concatenation) first.
3. GREEN in `top.py`: sort merged `measured` and `thin` sections by the
   canonical key (basis = `opportunity_low` if not None else
   `opportunity_score or 0.0`, descending, then id ascending) before
   slicing to `limit`.
4. QA: trust CLI suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
