# Round 120 — doctor `_redact_userinfo` urlsplit guard: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-120-doctor-redact-urlsplit-guard-design.md`

Reuses: the function's existing regex fallback. No new code path, no new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-120` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/cli/tests/test_doctor.py` —
   - `_redact_userinfo("http://user:pass@[::1")` → `"http://***@[::1"`, no raise.
   - `_redact("http://user:pass@[::1")` → same, credentials absent.
   - `Check(..., detail="http://user:pass@[::1").as_dict()` → detail redacted, no raise.
   - Regressions: valid bare IPv6 (`http://user:pass@[::1]/v1` →
     `http://***@[::1]/v1`) and embedded malformed unchanged.
   Run the new pins; confirm they raise `ValueError` first.
3. GREEN in `apps/cli/src/agentic_odi_cli/doctor.py`: wrap the `urlsplit`
   call in `_redact_userinfo` in `try/except ValueError`, falling through to
   the regex redactor when parsing fails.
4. QA: doctor suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification (incl. Round 79/98 merge notes),
   regenerate diff summary, `body-truth` OK, `gh pr edit`, `gh pr ready`.
