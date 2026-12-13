# Round 158 plan — triage provenance fail-closed

1. Screen prior diffs for `scripts/pr_triage.py`: only round 062 touched
   it (tier/size precedence); the author default is untouched there.
2. Verify first-hand: no-provenance labels extract as human and gate;
   empty/garbage author gates even at danger-zone/XL.
3. Open branch `opencode/2026-12-11-round-158` from `origin/main`; land
   this spec/plan and a draft PR before any code change.
4. RED: flip `test_extract_facts_defaults_to_human_and_empty` to expect an
   empty author label; add pins — unknown author never gated (danger/XL),
   no-provenance label set never adds the gate. Watch them fail.
5. GREEN: `extract_facts` defaults to `""` (AI precedence kept);
   `triage` fast-paths only exact `HUMAN_LABEL`, other unknown authors
   get gate=False + reviewer label.
6. Run the triage suite; `ruff check`/`ruff format` on touched paths.
7. `uv run python scripts/verify.py --changed`; record outcome honestly.
8. `pr_guards.py diff-summary` + `body-truth`, update PR body, mark ready.
