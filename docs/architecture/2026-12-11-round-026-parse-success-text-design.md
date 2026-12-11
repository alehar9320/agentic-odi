# Round 26 — successful tool text containing "not found:" is misclassified as an error

## The flaw

`parse_tool_result` (`packages/core/src/agentic_odi_core/remote.py`) returns
`None` on success by contract ("Return a classified error … or ``None`` on
success"). Its legacy prose fallback decides "is this an error at all" with:

```python
is_error = lowered.startswith("error:") or " not found:" in lowered
```

The unanchored substring test fires anywhere in the text, so **successful**
tool results that merely mention the phrase mid-text are classified as
`NOT_FOUND` errors:

- JSON success payload: `{"id": "JOB-1", "note": "the setting was not found: see help article"}`
  → `not_found`
- Prose success: `Outcome created. Preference note: theme not found: default applied.`
  → `not_found`

Reproduced on `origin/main` (40aa5cdd9). Callers are the CLI backend
(`backend.py`), the Studio chat path (`chat.py`), and `mcp_data.py` — all of
which treat a non-`None` result as a tool failure, so a successful call
quoting customer words (evidence text routinely contains "not found:")
surfaces as a spurious not-found error to the user/agent.

## Root cause

The prose fallback exists for peers predating the JSON envelope, whose
not-found failures are bare `NotFoundError` sentences of the exact shape
`"{Kind} not found: {resource_id}"` at the **start** of the message (or after
an `Error:` prefix). The trigger was written as a whole-text substring search
instead of recognizing that anchored shape, so any later mention of the same
words — in success JSON values, in quoted evidence, in notes — trips it. The
existing pin `test_parse_ignores_json_that_is_not_an_error` uses a note
without the colon ("not found is a word too"), just missing the trigger.

## Decision

Anchor the bare not-found trigger to the legacy message shape:

- Compute the message first (strip a leading `Error:` if present).
- `is_error` when the text carries the `Error:` prefix (unchanged), **or**
  when the message starts with the legacy not-found shape: a kind phrase of
  letters/spaces/hyphens/apostrophes followed by `not found:` —
  `^[A-Za-z][A-Za-z' -]* not found:` (case-insensitive).

JSON text starts with `{`/`[` and quoted prose mentions are preceded by
sentence punctuation, quotes, or other colons, so neither matches; the bare
legacy sentence (`Outcome not found: O-1`) still matches exactly. Marker
classification (`unreachable`, range/validation markers) is untouched and
still only runs for texts already deemed errors.

This is deliberately a trigger-shape fix, not a fallback removal: the dated
prose path stays until in-tree peers all ship the envelope (per the module's
own documented plan), but it stops claiming successful text.

## Non-goals

- No change to envelope parsing (`_envelope_error`) or to `Error:`-prefixed
  classification of any kind.
- No change to `_CODE_BY_ERROR` / `error_envelope` (round 25's territory).
- A success message that *starts* with a kind-shaped "… not found:" phrase
  remains indistinguishable from the legacy error format and stays
  classified as not-found — that ambiguity is the dated fallback's known
  price, unchanged by this round.

## Reuse

- The existing `Error:`-prefix handling and marker tables in
  `parse_tool_result` (same function); `re` is stdlib, already used across
  the core package.
- The legacy format is `NotFoundError`'s own message shape in `errors.py`
  (`f"{kind} not found: {resource_id}"`) — the anchor mirrors the producer
  instead of inventing a new pattern.
- Existing prose pins (`test_parse_falls_back_to_prose_for_a_peer_that_predates_the_envelope`,
  `test_parse_ignores_json_that_is_not_an_error`) define the behavior that
  must not move.
- No new dependency; provenance n/a.
