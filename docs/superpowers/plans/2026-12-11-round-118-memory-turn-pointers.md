# Round 118 — memory turn-pointer validation: atomic steps

Spec: `docs/superpowers/specs/2026-12-11-round-118-memory-turn-pointers-design.md`

Reuses: the module's existing `MemoryError` signal and the router's
`VALIDATION` (422) mapping. No new exception type, no schema change.

## Steps

1. Branch `opencode/2026-12-11-round-118` from `origin/main`; commit spec +
   this plan; push; open draft PR.
2. RED: add pins to `apps/studio-api/tests/test_studio_conversations.py` —
   - `append_turn` with a cross-conversation `parent_id` → `MemoryError`,
     and no turn inserted.
   - `append_turn` with a dangling `parent_id` → `MemoryError`.
   - Same-conversation parent and `None` parent still accepted (regression).
   - `set_head` dangling and cross-conversation → `MemoryError`, stored head
     unchanged; `set_head(None)` clears; valid head accepted (regression).
   - HTTP `PATCH /api/conversations/{id}` with dangling `head_id` → 422,
     stored head unchanged.
   Run the new pins; confirm they fail (pointers persisted) first.
3. GREEN in `memory.py`: in `append_turn` and `set_head`, after the
   conversation-exists check and inside the same lock/transaction, require a
   matching `message_id` row in the same conversation for any non-`None`
   pointer, else raise `MemoryError` naming the pointer. In `router.py`
   `patch_conversation`, add `MemoryError` → `VALIDATION` rung after the
   `ConversationNotFoundError` (404) rung.
4. QA: conversation/memory suites; `ruff check` + `ruff format --check`;
   then `uv run python scripts/verify.py --changed`.
5. Deliver: append final verification, regenerate diff summary,
   `body-truth` OK, `gh pr edit`, `gh pr ready`.
