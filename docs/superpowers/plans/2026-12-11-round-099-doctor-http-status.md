# Round 99 (doctor HTTP status) Implementation Plan

**Goal:** Doctor `_get`/`_post` report failure for HTTP >= 400, success otherwise.

**Spec:** `docs/superpowers/specs/2026-12-11-round-099-doctor-http-status-design.md`

## Global Constraints
- Screened rounds 1–98 by diff (doctor R79 redact / R98 URL helpers distinct sites).
- TDD: RED pins first (500 → (True, payload) today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/cli/tests/test_doctor.py`: _get 500 json → (False, payload); _get 200 json → (True, payload); _get 404 text → (False, text); _post 503 json → (False, payload); _post 200 → (True, payload). Fake transports via monkeypatch on doctor.httpx.
- [ ] Run RED: `uv run pytest apps/cli/tests/test_doctor.py -q -k "get or post or http"`.
- [ ] GREEN in `doctor.py`: parse body, then `status_code >= 400` → `(False, payload)` in both helpers.
- [ ] Run GREEN (doctor suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
