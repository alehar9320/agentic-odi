# Round 154 plan — survey import encoding

1. Screen prior round diffs for `apps/cli/src/agentic_odi_cli/survey.py`
   (`git log --all --oneline -- <path>`): only pre-round trust-surface commits
   touch it; no round 1–153 fix covers its encoding seam.
2. Verify the flaw first-hand with a disposable reproduction: BOM file →
   first header key `'\ufeffrespondent_id'`; CP1252 file → uncaught
   `UnicodeDecodeError`.
3. Open branch `opencode/2026-12-11-round-154` from `origin/main`; land this
   spec/plan and a draft PR before any code change.
4. RED: add pins to `apps/cli/tests/test_trust_cli.py` —
   (a) BOM-prefixed CSV imports (exit 0, rows land);
   (b) CP1252 CSV refused cleanly (`cannot read`, no traceback, non-zero exit).
   Watch both fail on `origin/main` behaviour.
5. GREEN: in `_read_rows`, open with `encoding="utf-8-sig"` and catch
   `UnicodeDecodeError` with the existing `OSError` branch, raising
   `typer.BadParameter` naming UTF-8.
6. Run the pins plus the surrounding survey-import suite; `ruff check` and
   `ruff format` on touched paths.
7. `uv run python scripts/verify.py --changed`; record the outcome honestly
   in the PR body.
8. `pr_guards.py diff-summary` + `body-truth`, update the PR body with final
   verification, mark ready for review.
