# Round 58 (chat input bounds) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:running-strong (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** `ChatRequest` rejects >5 attachments and >1000 messages at parse time; `_image_parts` forwards only `data:image/<type>;base64,…` URLs whose embedded media type matches the declared `content_type`.

**Architecture:** `MAX_ATTACHMENTS`/`MAX_CHAT_MESSAGES` constants in `schemas.py` used as `Field(max_length=…)`; `chat.py` imports `MAX_ATTACHMENTS` from schemas (single source) and validates data-url scheme+type in `_image_parts`.

**Tech Stack:** Python 3.10+, pydantic v2, pytest (`apps/studio-api/tests/test_studio_chat_stream.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-058-chat-input-bounds-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–57 hunks (verified: rounds 4/15 touched `chat.py` token/async paths; none bounded request schemas).
- Reuse ladder: pydantic list `max_length` idiom in the same module; single-sourced `MAX_ATTACHMENTS`. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (5000-item requests validate; evil data_urls forwarded).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- 6 attachments / 1001 messages → `ValidationError` at `ChatRequest` construction; at/under caps validate.
- `_image_parts`: https URL and `data:text/html` forwarded today → `[]` post-fix; mismatched declared type → `[]`; matching `data:image/png;base64` → one part (existing pin green).
- `chat.MAX_ATTACHMENTS` still resolves (tests reference it) via import from schemas.
- Existing chat-stream/brief/branches/focus suites green.

---

### Task 1: RED tests in `test_studio_chat_stream.py`

**Files:**
- Modify: `apps/studio-api/tests/test_studio_chat_stream.py` (near existing attachment tests ~line 543)

**Interfaces:**
- Consumes: `ChatRequest`, `AttachmentRef`, `chat._image_parts`.
- Produces: failing pins for unbounded lists and unsafe data URLs.

- [ ] **Step 1: Write the failing tests**

```python
def test_chat_request_bounds_attachments_and_messages():
    with pytest.raises(ValidationError):
        ChatRequest(..., attachments=[AttachmentRef(name="x")] * 6)
    with pytest.raises(ValidationError):
        ChatRequest(..., messages=[ChatMessage(role="user", content="hi")] * 1001)

def test_image_parts_only_forward_matching_image_data_urls():
    evil = AttachmentRef(name="x.png", content_type="image/png", data_url="https://evil.example/x.png")
    html = AttachmentRef(name="y.png", content_type="image/png", data_url="data:text/html;base64,AAAA")
    mismatched = AttachmentRef(name="z.png", content_type="image/jpeg", data_url="data:image/png;base64,AAAA")
    assert chat._image_parts([evil, html, mismatched]) == []
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest apps/studio-api/tests/test_studio_chat_stream.py -q`
Expected: FAIL — 5000-item requests validate; evil/type-mismatched data_urls forwarded.

- [ ] **Step 3: Implement caps + data-url validation**

`schemas.py`: `MAX_ATTACHMENTS = 5`, `MAX_CHAT_MESSAGES = 1000`;
`Field(default_factory=list, max_length=…)` on both list fields.
`chat.py`: import `MAX_ATTACHMENTS` from schemas (delete local def);
`_image_parts`: regex `^data:(image/[a-z0-9.+-]+);base64,` IGNORECASE +
declared-type equality (lowercased) before forwarding.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest apps/studio-api/tests/test_studio_chat_stream.py apps/studio-api/tests/test_studio_chat_branches.py apps/studio-api/tests/test_studio_brief.py apps/studio-api/tests/test_studio_focus.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/studio-api/src/agentic_odi_studio_api/studio/schemas.py apps/studio-api/src/agentic_odi_studio_api/studio/chat.py apps/studio-api/tests/test_studio_chat_stream.py
git commit -m "fix(studio-api): bound chat request lists at parse and validate image data URLs"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear) and report actual
outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-058`; check `body-truth`;
update the draft PR from the plan commit.
