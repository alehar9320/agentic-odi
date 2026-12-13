# Round 132 — device-ID issuance race: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-132-device-id-race-design.md`

Reuses: the updater lock's `O_CREAT|O_EXCL` create-exclusive idiom
(`agentic_odi_cli/update.py` `_acquire_lock`), adapted to identity
convergence. No new dependency.

## Steps

1. Branch `opencode/2026-12-11-round-132` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_events.py` —
   - 20 barrier-released threads calling `resolve_device_id` on one fresh
     path converge on exactly one id, equal to the file content.
   - A pre-existing empty device file is recovered: minted id persisted and
     reused on the next call.
   Run the new pins; confirm split-brain ids first.
3. GREEN in `events.py` `resolve_device_id`: keep env/existing fast paths;
   create exclusively (`os.open(O_CREAT|O_EXCL|O_WRONLY, 0o600)`, single
   `os.write`, best-effort chmod); losers poll-read (50×2 ms) for the
   winner's id, then unlink a still-empty husk and retry, bounded attempts,
   final read-or-`OSError`.
4. QA: events suite; `ruff check` + `ruff format --check`; then
   `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
