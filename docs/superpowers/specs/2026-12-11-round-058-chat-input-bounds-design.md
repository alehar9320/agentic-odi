# Round 58 — Studio chat inputs unbounded at the schema boundary; `_image_parts` forwards any `data_url` scheme

## The flaw

The Studio sidecar's chat endpoint parses `ChatRequest`
(`apps/studio-api/.../studio/schemas.py:265-283`) before any of its
careful downstream bounding runs:

- `messages: list[ChatMessage] = Field(default_factory=list)` — **no
  `max_length`**.
- `attachments: list[AttachmentRef] = Field(default_factory=list)` —
  **no `max_length`**, even though each `AttachmentRef` individually caps
  `text` (80k) and `data_url` (8M chars).

The bounding that exists (`chat.py:74` `MAX_ATTACHMENTS = 5`,
`_attachment_block`/`_image_parts` slicing `attachments[:5]`,
`MAX_ATTACHMENT_TEXT` truncation) applies only *after* the full list has
been parsed, validated, and held in memory. Verified first-hand on
`origin/main` (40aa5cdd9): a `ChatRequest` with **5,000 attachments and
5,000 messages validates successfully**; the server then slices to 5.
The parse cost, memory, and any per-item validation work for the other
4,995 items is spent regardless — caps that apply after unbounded
parsing do not bound the input, they bound the *use*.

Companion defect in `_image_parts` (`chat.py:220-225`): an attachment is
forwarded to the LLM backend as an `image_url` part whenever
`data_url` is set and the client-supplied `content_type` starts with
`image/` — the `data_url` string itself is never checked to be an image
data URL. Verified: `content_type="image/png"` with
`data_url="https://evil.example/x.png"` and with
`data_url="data:text/html;base64,…"` are both forwarded verbatim as
image parts. The field's name and docstring promise data URLs for
backends that accept them; the code accepts any URL string a client
labels as an image, including remote URLs the backend will fetch
server-side (SSRF-shaped) and non-image data URLs.

Screened: rounds 4/15/31 touched `chat.py` (token presenting, async
migration, tool-round cap) — different sites; no round bounded chat
request schemas. Round 58 is the input-boundary completion of those.

## Root cause

Bounds were defined at the *consumption* layer (how much of the parsed
request the turn loop will use) instead of the *parse* layer (how much
request the server will accept). Pydantic `Field(max_length=…)` on
scalar fields shows the boundary discipline was known — `text` and
`data_url` item caps exist — but the two list fields that multiply
those caps by an unbounded count slipped through, and `_image_parts`
trusted two client-controlled fields (`content_type`, `data_url`)
against each other without ever inspecting the URL's own scheme.

## Why it matters

The sidecar is a long-lived local server any local process (or, when
exposed, network peer with the studio token) can POST to. Unbounded
lists mean unbounded parse memory/CPU per request before any authz/logic
bound engages — a trivial resource-exhaustion shape against the very
process that holds the workspace. The `data_url` forwarding additionally
turns the LLM backend into a confused deputy: it will fetch/accept
attacker-chosen URLs the user never saw, because the client field
asserted "image" and nothing checked the assertion.

## Decision

Bound at the schema boundary; validate the data URL's own scheme:

1.app **`ChatRequest.attachments`: `max_length=5`**, mirroring the
   `MAX_ATTACHMENTS = 5` the turn loop already enforces by slicing —
   requests beyond what the server would ever use are rejected at parse
   (422) instead of parsed-then-discarded. The constant's single home
   moves to `schemas.py` (`MAX_ATTACHMENTS`), imported by `chat.py`, so
   schema and slice cannot drift.
2. **`ChatRequest.messages`: `max_length=1000`** — generous vs any real
   conversation the client resends wholesale per turn (hundreds of
   turns), finite against unbounded parse. Named `MAX_CHAT_MESSAGES` in
   `schemas.py` beside the field.
3. **`_image_parts` validates the data URL itself**: forward only when
   `data_url` matches `^data:(image/<type>);base64,` (case-insensitive)
   **and** the embedded media type equals the declared `content_type`
   (both normalized lowercase). Remote URLs, `data:text/html`, and
   type-mismatched payloads are skipped silently (same as today's
   non-image attachments), so legitimate client-sent image data URLs
   (the only shape the Studio client produces, pinned by existing
   tests) flow unchanged.

Item-level caps (`text`, `data_url` lengths) and downstream slicing/
truncation stay as defense in depth.

## Non-goals

- No per-message `content` length cap in this round (list-count bound is
  the scout-verified gap; content-size policy interacts with tool-result
  payloads the client legitimately resends and deserves its own
  measured bound, not a guess).
- No change to attachment text/image *use* semantics for in-bound
  requests (first-5 slice, truncation) — now unreachable excess is
  rejected at parse instead.
- No transport/body-size changes at the server framework layer.

## Reuse

- Pydantic `Field(max_length=…)` list bounding already idiomatic in this
  schema module (every scalar cap beside these fields).
- `MAX_ATTACHMENTS` single-sourced from `schemas.py` into `chat.py`
  (chat already imports heavily from schemas) — one definition serving
  parse bound and use slice.
- The data-URL shape regex mirrors the contract the Studio client
  actually produces (`data:image/png;base64,…`, pinned by existing
  chat-stream tests).
- No new dependency; provenance n/a.
