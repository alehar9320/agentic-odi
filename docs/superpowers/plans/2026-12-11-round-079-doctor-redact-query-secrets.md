# Round 79 (doctor redact query secrets) Implementation Plan

**Goal:** Doctor output scrubs secret query/fragment params from URLs anywhere in check text.

**Spec:** `docs/superpowers/specs/2026-12-11-round-079-doctor-redact-query-secrets-design.md`

## Global Constraints
- Screened rounds 1–78 (round 17 doctor auth probes distinct site).
- TDD: RED pins first (query secrets survive today).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` between runs.

### Task 1: RED→GREEN
- [ ] Add pins to `apps/cli/tests/test_doctor.py`: bare-URL `exaApiKey` scrubbed (other params kept); sentence-embedded `api_key` scrubbed; userinfo+token both scrubbed; fragment `access_token` scrubbed; `monkey=`/`author=` preserved; env-value replace still works.
- [ ] Run RED: `uv run pytest apps/cli/tests/test_doctor.py -q`.
- [ ] GREEN in `doctor.py`: `_is_secret_param` (token/camel/squashed rules), `_scrub_param_pairs`, `_redact_url_secrets` (URL regex + urlsplit rebuild + trailing-punct restore); wire into `_redact` between userinfo and env passes.
- [ ] Run GREEN (doctor suite); ruff check/format.
- [ ] Commit + push.

### Task 2: Verify and PR
- [ ] `uv run python scripts/verify.py --changed` (report actual outcome; free disk caches first).
- [ ] PR body via `pr_guards.py diff-summary` + `body-truth`; `gh pr ready`.
