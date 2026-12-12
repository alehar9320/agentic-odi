# Round 142 — demo clear preflight abort: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-142-demo-clear-cascade-design.md`

Reuses: the cascades' own deletion scopes as the blocker definition and the
CLI's error-exit idiom. No repository change.

## Steps

1. Branch `opencode/2026-12-11-round-142` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pin to `apps/cli/tests/test_demo_cli.py` — load demo, add a
   user outcome (service) on the demo job/step, `demo clear --yes` →
   nonzero exit, output says nothing was removed, user outcome and demo
   rows all still present. Confirm silent deletion first.
3. GREEN in `demo.py` `clear()`: before any deletion, collect non-demo
   rows referencing demo jobs/steps (mirroring both cascade scopes, plus
   evidence link references); if any, echo the named blockers error and
   raise `typer.Exit(code=1)` deleting nothing. Clean case unchanged.
4. QA: demo CLI + core demo suites; `ruff check` + `ruff format --check`;
   then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
