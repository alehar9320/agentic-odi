# Round 139 — `list_messages` pagination validation: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-139-list-messages-pagination-design.md`

Reuses: `page()`'s validated-pagination contract (messages and wording) at
the conversation-tail seam, mirrored identically in both repositories.

## Steps

1. Branch `opencode/2026-12-11-round-139` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `packages/core/tests/test_conversations.py` —
   - `conversation_thread(limit=0)` → `[]`.
   - `conversation_thread(limit=-2)` → `ValueError` matching
     "limit must be >= 0".
   - `conversation_thread(limit=2, before="nope")` → `ValueError` matching
     "unknown message".
   - Known-`before` tail and default full-thread behavior unchanged
     (existing pins).
   Run the new pins; confirm silent degeneration first.
3. GREEN: identical validation in `InMemoryRepository.list_messages` and
   `SQLiteRepository.list_messages` — reject negative limit with
   `page()`'s message, reject unknown `before` naming the cursor, and
   return `[]` for `limit == 0` instead of `items[-0:]`.
4. QA: conversations + repository suites; `ruff check` +
   `ruff format --check`; then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
