# Round 156 plan — evaluate backend parity

1. Screen prior round diffs for `_evaluate_outcome`/`evaluate_outcome`
   changes in `apps/cli/src/agentic_odi_cli/backend.py`: no round branch
   touches the handler.
2. Verify first-hand: local `evaluate_outcome` with a missing job returns
   a success-shaped JSON string; `get_outcomes` on the same job raises
   `BackendError`; MCP answers via `_fail` and the remote parser converts
   that to `BackendError`.
3. Open branch `opencode/2026-12-11-round-156` from `origin/main`; land
   this spec/plan and a draft PR before any code change.
4. RED: add a pin to `apps/cli/tests/test_backend.py` beside the existing
   remote-parse evaluate pin — local backend raises `BackendError` for a
   missing job. Watch it fail (call returns normally).
5. GREEN: replace the embedded-error return with
   `raise BackendError(job_not_found(job_id))`.
6. Run the pin plus the backend suite; `ruff check`/`ruff format` on
   touched paths.
7. `uv run python scripts/verify.py --changed`; record the outcome honestly.
8. `pr_guards.py diff-summary` + `body-truth`, update PR body, mark ready.
