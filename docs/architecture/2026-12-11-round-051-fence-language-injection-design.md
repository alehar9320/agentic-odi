# Round 51 — website fence language attribute injects arbitrary HTML into the built site

## The flaw

`website/tools/markdown_render.py` renders every guide in `docs/` into the
published website. Its module docstring promises the invariant: "Raw HTML
in a guide is not passed through: the guides are repository content, and a
page that renders unfiltered markup from a file is a page that can be
injected into."

The fence renderer breaks its own invariant through the one attribute it
interpolates raw (`markdown_render.py:74-83`):

```python
language = info.split()[0] if info else ""
...
return f'<pre class="highlight"><code class="language-{language}">{markup}</code></pre>'
```

The fence info string is guide-controlled text. A fence opening line of
`` ```python"><script>alert(1)</script> `` yields
`language = 'python"><script>alert(1)</script>'`, which is interpolated
verbatim into the class attribute — breaking out of the attribute and
injecting arbitrary HTML/script into the built page. Verified first-hand
on `origin/main` (40aa5cdd9):

```
<pre class="highlight"><code class="language-python"><script>alert(1)</script>">print(1)
</code></pre>
```

This runs in CI (`build_site.py --out _site` on every PR) and locally via
`verify.py`, so any merged (or locally built, unreviewed) guide with a
crafted fence executes script on the deployed site — stored XSS from
guide content, through the exact renderer whose job is to neutralize
guide HTML (the `html: False` markdown setting and the mermaid branch's
`escape()` show the intent everywhere else).

Adjacent defect in the same renderer (scout-verified): `_highlight_code`
returns `""` when no lexer can be found/guessed, and the caller then
returns `""` for the whole fence — silently deleting the code block from
the page instead of rendering it as escaped plain text. Content loss
with no error, from the same "trust the fence metadata" shape.

Screened: no round 1–50 branch touched `markdown_render.py` (round 39
guarded the build *directory*; round 42 contained rendered *names*;
neither touched fence rendering).

## Root cause

The language token was treated as a trusted enum (python, bash, …)
because every real guide uses one — but it arrives as free text from the
info string, and the renderer interpolates it into an HTML attribute
without escaping or validation. The mermaid branch right above escapes
its content correctly, showing the pattern was known; the highlighted
branch simply never applied the same discipline to its attribute. The
empty-string fallback in `_highlight_code` is the same shape in miniature:
an unhandled input class (unknown language + unguessable code) silently
produces absence instead of a safe degradation.

## Why it matters

Guide content is contributor/PR-controlled input to a publishing
pipeline. One crafted fence in any merged docs change turns the deployed
site into a script-injection vehicle for every reader — credential
phishing, content defacement, drive-by downloads under the project's
domain reputation. It also voids the module's documented security
invariant, so reviewers trusting that invariant won't look for it.

## Decision

Neutralize the language attribute and never drop a fence:

1. **Whitelist the language token.** `language` is accepted only if it
   matches `^[A-Za-z0-9_+#.-]+$` (the characters real lexer names use:
   `python`, `c++`, `c#`, `objective-c`, `ipython3`…); anything else is treated
   as no language (`""`). This runs before the mermaid check's consumers
   and before lexer lookup, so a crafted info string can neither break
   out of the attribute nor reach `get_lexer_by_name` as arbitrary text.
2. **Escape at interpolation regardless.** The surviving token is emitted
   via `escape(language, quote=True)` (already imported and used for
   mermaid) — defense in depth if the whitelist ever loosens.
3. **Omit the class suffix when there is no valid language**: render
   `<code>` with no `language-` class instead of `language-` with an
   empty suffix.
4. **Plain-text fallback instead of dropping.** `_highlight_code`
   returns `escape(code)` when no lexer is found or guessable, so every
   fence's content always renders (escaped), never vanishes.

Valid fences (`python`, `bash`, `mermaid`, unknown-but-sane tokens like
`text`) render byte-identically to today.

## Non-goals

- No change to highlighting style/lexer selection for valid languages,
  mermaid handling, heading/table renderers, or the `html: False`
  raw-HTML policy.
- No guide-content linting beyond the fence info string (slug/front-matter
  validation was round 42; this is the renderer's own output boundary).
- No CSP additions (defense belongs in the renderer, per round 47's
  lesson).

## Reuse

- `html.escape` already imported in this module and already used for the
  mermaid branch's content — same discipline extended to the attribute.
- The token-whitelist idiom used for slugs in `docs_index.py` (round 42)
  and safe-href policying in the Studio (round 47): validate shape at the
  boundary, escape at the sink.
- Existing `test_docs_render.py` pins (features render, raw HTML inert,
  mermaid branch, comment-in-fence) as regression base.
- No new dependency; provenance n/a.
