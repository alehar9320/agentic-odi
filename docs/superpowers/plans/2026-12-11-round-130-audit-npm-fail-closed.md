# Round 130 — npm audit fail-closed: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-130-audit-npm-fail-closed-design.md`

Reuses: the gate's existing `_print_issues` + return-1 fail-closed shape.
No new exception type, no workflow change.

## Steps

1. Branch `opencode/2026-12-11-round-130` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `tests/scripts/test_audit_ignore.py` —
   - Parametrized unusable reports (error payload, `{}`, old `advisories`
     format, top-level `[]`, top-level `"text"`) →
     `unignored_npm_advisories` raises `ValueError` matching
     "vulnerabilities".
   - `main(["--npm-json", <error report>])` returns 1, stderr names the
     unusable report, stdout carries no OK line.
   - Regression: `{"vulnerabilities": {}}` still filters to `[]` and a
     valid clean report still passes `main` with 0.
   Run the new pins; confirm fail-open (OK/exit 0) first.
3. GREEN in `scripts/audit_ignore.py`: require a dict report with a dict
   `vulnerabilities` in `unignored_npm_advisories` (else `ValueError`);
   catch `ValueError` around the filter call in `main`, print the unusable
   report issue, return 1.
4. QA: audit-ignore suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
