# Round 51 (fence language injection) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:running-strong (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) signature syntax for tracking.

**Goal:** A crafted fence info string can no longer inject HTML into built pages: the language token is whitelisted (`^[A-Za-z0-9_+.-]+$`, else no language), attribute-escaped at interpolation, and unhighlightable fences render as escaped plain text instead of being dropped.

**Architecture:** In `website/tools/markdown_render.py`: sanitize `language` in `_fence_renderer.render` before mermaid/highlight use; emit `class="language-{escape(language, quote=True)}"` only when a valid language survives; `_highlight_code` falls back to `escape(code)` instead of `""`.

**Tech Stack:** Python 3.10+, markdown-it/pygments (existing), pytest (`website/tests/test_docs_render.py`).

**Spec:** `docs/superpowers/specs/2026-12-11-round-051-fence-language-injection-design.md`

## Global Constraints

- Read `VISION.md` and `CONSTITUTION.md` first; do not edit them.
- Screened out: rounds 1–50 hunks (verified: no round branch touched `markdown_render.py`; round 39 guarded build directory, round 42 contained rendered names).
- Reuse ladder: `html.escape` already imported/used for mermaid; whitelist idiom from round 42 slug validation. No new dependency. Provenance: n/a.
- TDD: RED tests watched failing first (script tag in output).
- Sandbox disk nearly full: free `/tmp/pytest-of-agent` and `.mypy_cache` between runs.

## Review Focus

- Crafted fence `python"><script>alert(1)</script>`: output contains no `<script>` element and no attribute breakout; code content still rendered (highlighted via guess or plain).
- Unknown-but-sane language (`text`, `c++`): renders with its language class as today.
- Unguessable-code fence: content present escaped, fence not dropped.
- Existing pins green: features render, raw HTML inert, mermaid branch, comment-in-fence kept.

---

### Task 1: RED tests in `test_docs_render.py`

**Files:**
- Modify: `website/tests/test_docs_render.py`

**Interfaces:**
- Consumes: `markdown_render.render`.
- Produces: failing pins for attribute breakout and fence dropping.

- [ ] **Step 1: Write the failing tests**

```python
def test_a_crafted_fence_language_cannot_inject_html():
    html = markdown_render.render(
        '```python"><script>alert(1)</script>\nprint(1)\n```\n',
        source_path="docs/x.md",
    )
    assert "<script>alert(1)</script>" not in html
    assert 'class="language-python">' not in html  # no breakout into a bogus class attr
    assert "print(1)" in html

def test_an_unhighlightable_fence_still_renders_its_content():
    html = markdown_render.render("```\x00???\nplain content here\n```\n", source_path="docs/x.md")
    assert "plain content here" in html
```
(Adapt the second case to whatever input actually drives `_highlight_code` to `""` on main — verify by running it RED first; if guess_lexer always succeeds on reachable inputs, pin the fallback via a directly unguessable/empty-lexer case or drop this pin and note it.)

- [ ] **Step 2: Run tests to verify they fail**

Run: `uv run pytest website/tests/test_docs_render.py -q`
Expected: FAIL — `<script>alert(1)</script>` present verbatim in output.

- [ ] **Step 3: Implement whitelist + escape + fallback**

`markdown_render.py`: module-level `_LANGUAGE_RE = re.compile(r"^[A-Za-z0-9_+.-]+$")`;
in fence render, `language = token if _LANGUAGE_RE.match(token) else ""`;
emit class attr only when language, via `escape(language, quote=True)`;
`_highlight_code` final fallback returns `escape(code)`.

- [ ] **Step 4: Run tests to verify they pass**

Run: `uv run pytest website/tests/test_docs_render.py -q`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add website/tools/markdown_render.py website/tests/test_docs_render.py
git commit -m "fix(website): fence language can no longer inject HTML into built pages"
```

### Task 2: Verify and PR

**Files:**
- Modify: none planned.

- [ ] **Step 1: Changed-slice verification**

Run: `uv run python scripts/verify.py --changed`, then `--default`
(clear `.mypy_cache` first if spurious errors appear; the default tier's
website build step exercises the renderer over all real guides) and
report actual outcomes.

- [ ] **Step 2: Keep the PR body true**

Generate diff summary via `pr_guards.py diff-summary --base-ref origin/main
--head-ref origin/opencode/2026-12-11-round-051`; check `body-truth`;
update the draft PR from the plan commit.
