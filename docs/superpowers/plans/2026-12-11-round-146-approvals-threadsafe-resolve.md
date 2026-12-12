# Round 146 — approval resolve thread-safe delivery: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-146-approvals-threadsafe-resolve-design.md`

Reuses: `asyncio`'s `call_soon_threadsafe` and the registry's existing
lock/pop exactly-once discipline. No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-146` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/studio-api/tests/test_studio_approvals.py` —
   - A resolver thread answering after ~0.2s wakes `wait_for_decision`
     promptly (approved decision, elapsed well under a 6s timeout;
     pre-fix it sleeps to the timeout).
   - Double-resolve (second call from off-loop) still raises
     `ApprovalNotFoundError` exactly once.
   Run the new pins; confirm the hang first.
3. GREEN in `approvals.py`: store `(future, loop)` per pending id in
   `open()`; `resolve()` pops under the lock then delivers via
   `loop.call_soon_threadsafe` with an on-loop `future.done()` guard
   before `set_result`. `discard`/`cancel_all` mechanically unpack.
4. QA: approvals suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
