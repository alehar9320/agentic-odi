"""The markdown pipeline: the repository's guides must render faithfully."""

from __future__ import annotations

import re

import markdown_render
from artifact_a11y import audit_html
from site_support import _built_root, all_pages, read_page


def test_markdown_features_render():
    html = markdown_render.render(
        "# Title\n\n"
        "| a | b |\n|---|---|\n| 1 | 2 |\n\n"
        "- one\n  - nested\n\n"
        "```python\nprint('hi')\n```\n",
        source_path="docs/example.md",
    )
    assert "<table" in html
    assert "<ul>" in html
    assert "nested" in html
    assert "<pre" in html and "print" in html
    assert 'class="highlight"' in html


def test_a_guide_table_is_named_for_a_reader_who_cannot_see_it():
    """Columns are scoped, and the table takes the name of its heading.

    Markdown has no caption syntax, and rewriting a maintainer's guide to add
    one would be the worse trade. The renderer already mints a stable anchor for
    every heading, so the table points at the heading a sighted reader uses to
    find it — which is the same piece of information, given to the reader who
    cannot see the layout.
    """
    html = markdown_render.render(
        "## The eight stages\n\n| stage | output |\n|---|---|\n| Listen | quotes |\n",
        source_path="docs/example.md",
    )
    assert '<th scope="col">' in html
    assert '<table aria-labelledby="the-eight-stages">' in html
    assert audit_html(f"<main><h1>Guide</h1>{html}</main>") == []


def test_a_crafted_fence_language_cannot_inject_html():
    html = markdown_render.render(
        '```python"><script>alert(1)</script>\nprint(1)\n```\n',
        source_path="docs/x.md",
    )
    assert "<script>alert(1)</script>" not in html
    assert 'class="language-python">' not in html
    assert "print" in html


def test_an_unhighlightable_fence_still_renders_its_content(monkeypatch):
    from pygments.util import ClassNotFound

    def no_lexer(name, **kwargs):
        raise ClassNotFound(name)

    monkeypatch.setattr(markdown_render, "get_lexer_by_name", no_lexer)
    monkeypatch.setattr(markdown_render, "guess_lexer", no_lexer)

    html = markdown_render.render(
        "```zzunknown\nplain content here\n```\n",
        source_path="docs/x.md",
    )
    assert "plain content here" in html


def test_sharp_fence_aliases_keep_explicit_lexer_selection():
    csharp_html = markdown_render.render("```c#\nint x = 1;\n```\n")
    assert 'class="language-c#"' in csharp_html
    assert '<span class="kt">int</span>' in csharp_html

    fsharp_html = markdown_render.render("```f#\nlet x = 1\n```\n")
    assert 'class="language-f#"' in fsharp_html
    assert '<span class="k">let</span>' in fsharp_html


def test_markdown_does_not_pass_through_raw_html():
    html = markdown_render.render(
        "<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n",
        source_path="docs/x.md",
    )
    # The tags are escaped, so they are inert text rather than markup.
    assert "<script>" not in html
    assert "<img" not in html
    assert "&lt;script&gt;" in html


def test_headings_get_anchors():
    html = markdown_render.render("## First section\n\n## Second section\n")
    assert 'id="first-section"' in html
    assert 'id="second-section"' in html


def test_each_heading_links_to_itself():
    html = markdown_render.render("## First section\n\n### Deeper detail\n")

    assert html.count('class="heading-anchor"') == 2
    assert 'href="#first-section"' in html
    assert 'href="#deeper-detail"' in html
    assert 'aria-label="Copy link to this section"' in html


def test_duplicate_headings_link_to_their_own_anchor():
    html = markdown_render.render("## Setup\n\n## Setup\n")

    assert 'href="#setup"' in html
    assert 'href="#setup-1"' in html


def test_the_section_link_is_not_part_of_the_heading_text():
    html = markdown_render.render("## Install the CLI\n")

    assert markdown_render.headings(html) == [
        {"level": "2", "anchor": "install-the-cli", "text": "Install the CLI"}
    ]


def test_duplicate_headings_get_unique_anchors():
    html = markdown_render.render("## Setup\n\n## Setup\n")
    assert 'id="setup"' in html
    assert 'id="setup-1"' in html


def test_a_guides_own_title_is_lifted_out_of_the_body():
    body, title = markdown_render.take_title("# Running The Living Studio\n\nProse.\n")
    assert title == "Running The Living Studio"
    assert "# Running The Living Studio" not in body
    assert "Prose." in body


def test_a_guide_without_a_title_is_left_alone():
    body, title = markdown_render.take_title("Prose first.\n\n# Later heading\n")
    assert title is None
    assert body.startswith("Prose first.")


def test_the_rendered_guide_links_to_its_source():
    html = markdown_render.render("Prose.\n", source_path="docs/cli.md")
    assert "docs/cli.md" in html
    assert "https://github.com/alehar9320/agentic-odi/blob/main/docs/cli.md" in html


def test_guide_links_resolve_to_the_rendered_pages():
    html = markdown_render.render(
        "See [the studio](living-studio.md#the-room).\n",
        source_path="docs/local-llm.md",
        link_map={"docs/living-studio.md": "docs/studio/index.html"},
        page_path="docs/local-llm/index.html",
    )
    assert 'href="../studio/#the-room"' in html


def test_unpublished_guides_link_back_to_the_repository():
    html = markdown_render.render(
        "See [data flow](data-flow.md).\n",
        source_path="docs/architecture/README.md",
        link_map={"docs/architecture/README.md": "docs/architecture/index.html"},
        page_path="docs/architecture/index.html",
    )
    assert (
        "https://github.com/alehar9320/agentic-odi/blob/main/docs/architecture/data-flow.md" in html
    )


def test_html_comments_are_dropped_from_a_guide():
    """A tool's generation marker is a comment, so it must not render as text."""
    html = markdown_render.render(
        "Before.\n\n<!-- BEGIN GENERATED -->\n\n| a |\n|---|\n| 1 |\n\n<!-- END GENERATED -->\n",
        source_path="docs/integration.md",
    )
    assert "BEGIN GENERATED" not in html
    assert "END GENERATED" not in html
    assert "Before." in html
    assert "<table>" in html


def test_a_comment_shown_inside_a_code_fence_is_kept():
    """A comment is only stripped as prose; an example in a fence is content."""
    html = markdown_render.render(
        "```html\n<!-- example -->\n```\n",
        source_path="docs/integration.md",
    )
    assert "&lt;!-- example --&gt;" in html or "<!-- example -->" in html


def test_a_mermaid_fence_is_a_diagram_not_highlighted_code():
    html = markdown_render.render('```mermaid\ngraph BT\n    a["core"] --> b["cli"]\n```\n')
    assert '<pre class="mermaid">' in html
    assert 'class="highlight"' not in html


def test_diagram_source_is_escaped_until_the_renderer_draws_it():
    html = markdown_render.render(
        '```mermaid\nflowchart LR\n    A["<img src=x onerror=alert(1)>"] --> B\n```\n'
    )
    assert "&lt;img" in html
    assert "<img" not in html


def test_the_renderer_loads_exactly_where_a_diagram_is_drawn():
    drawn = sorted(page for page in all_pages() if '<pre class="mermaid">' in read_page(page))
    asking = sorted(page for page in all_pages() if "assets/diagrams.js" in read_page(page))
    assert drawn == asking, "a page paid for the runtime without a diagram, or lost its picture"
    assert drawn, "no guide renders a diagram any more"


def test_the_mermaid_runtime_is_vendored_rather_than_fetched():
    assert _built_root("assets/mermaid/mermaid.min.js").is_file()
    assert _built_root("assets/mermaid/LICENSE").is_file()
    fetched = [
        page
        for page in all_pages()
        if re.search(r"jsdelivr|unpkg|cdn\.js\.cloudflare", read_page(page))
    ]
    assert not fetched, f"pages reach a third-party CDN: {fetched}"


# ---------------------------------------------------------------- page weight


def test_whitespace_between_block_tags_is_removed():
    from build_site import compact_html

    html = '<div class="a">\n  <p>one</p>\n\n  <p>two</p>\n</div>\n'

    assert compact_html(html).strip() == '<div class="a"><p>one</p><p>two</p></div>'


def test_whitespace_between_inline_tags_still_separates_words():
    from build_site import compact_html

    html = "<p><span>a</span>\n<span>b</span> <em>c</em></p>\n"

    assert compact_html(html).strip() == "<p><span>a</span> <span>b</span> <em>c</em></p>"


def test_code_blocks_keep_every_byte():
    from build_site import compact_html

    html = '<pre class="highlight"><code>a\n  b\n</code></pre>\n<p>x</p>\n'

    assert (
        compact_html(html).strip() == '<pre class="highlight"><code>a\n  b\n</code></pre><p>x</p>'
    )


def test_compact_markup_preserves_spaces_between_inline_tags():
    from build_site import _compact_markup

    html = '<p>Use <a href="/x">the tool</a> <strong>daily</strong> now</p>'

    assert _compact_markup(html) == html


def test_compact_markup_preserves_spaces_around_inline_code():
    from build_site import _compact_markup

    html = "<p>Use <code>odi</code> now</p>"

    assert _compact_markup(html) == html


def test_compact_markup_drops_whitespace_between_block_tags():
    from build_site import _compact_markup

    html = "<div>\n  <p>one</p>\n  <p>two</p>\n</div>"

    assert _compact_markup(html) == "<div><p>one</p><p>two</p></div>"


def test_compact_markup_keeps_pre_content_byte_identical():
    from build_site import _compact_markup

    html = "<pre><code>a\n  b\n</code></pre>"

    assert _compact_markup(html) == html
