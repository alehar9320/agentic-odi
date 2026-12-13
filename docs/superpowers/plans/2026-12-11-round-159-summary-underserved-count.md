# Round 159 plan — summary underserved count

1. Screen prior round diffs for `render_job_summary`: `render.py` is
   touched by no round branch.
2. Verify first-hand: 12 outcomes above 10 → top=5 reports 5, top=0
   reports 0 plus "none above 10", top=-3 reports 7.
3. Open branch `opencode/2026-12-11-round-159` from `origin/main`; land
   this spec/plan and a draft PR before any code change.
4. RED: add pins to `apps/cli/tests/test_summary_cli.py` — total count
   under `--top 1`, `--top 0` honesty, JSON `underserved_count`,
   negative `--top` rejected. Watch them fail.
5. GREEN: count `underserved_all` before slicing in
   `render_job_summary` (clamp `top` at 0, honest top=0 line, additive
   JSON `underserved_count`); add `min=0` to the CLI `--top` option.
6. Run the pins plus summary/render suites; `ruff check`/`ruff format`.
7. `uv run python scripts/verify.py --changed`; record outcome honestly.
8. `pr_guards.py diff-summary` + `body-truth`, update PR body, mark ready.
