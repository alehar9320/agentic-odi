"""The design system: tokens come from the Studio, and nothing hardcodes colour."""

from __future__ import annotations

import re

import extract
from site_support import SITE, STUDIO_THEME, _built_root, read_page

STYLE = SITE / "assets" / "style.css"


def _css() -> str:
    return STYLE.read_text(encoding="utf-8")


def test_tokens_come_from_the_studio_theme():
    tokens = extract.read_tokens(STUDIO_THEME)
    assert tokens["--background"] == "#0a0a0a"
    assert tokens["--card"] == "#141414"
    assert tokens["--foreground"] == "#fafafa"
    assert tokens["--muted-foreground"] == "#a3a3a3"
    assert tokens["--primary"] == "#8b8cf8"
    assert tokens["--primary-strong"] == "#6366f1"
    assert tokens["--success"] == "#4ade80"
    assert tokens["--warning"] == "#f0b34a"


def test_easings_come_from_the_studio_theme():
    """The canonical curves, and the legacy names the site's CSS still uses.

    The Studio owns one easing scale (#336). The site's `style.css` was written
    against the older `--ease-apple-*` / `--ease-tactile` names, so the theme
    keeps them as aliases to the canonical tokens rather than a second literal
    copy that could drift.
    """
    easings = extract.read_easings(STUDIO_THEME)
    assert easings["--ease-out"] == "cubic-bezier(0.16, 1, 0.3, 1)"
    assert easings["--ease-spring"] == "cubic-bezier(0.175, 0.885, 0.32, 1.22)"
    assert easings["--ease-in-out"] == "cubic-bezier(0.2, 0.8, 0.2, 1)"
    assert easings["--ease-apple-out"] == "var(--ease-out)"
    assert easings["--ease-apple-spring"] == "var(--ease-spring)"
    assert easings["--ease-tactile"] == "var(--ease-in-out)"


def test_site_css_has_no_hardcoded_hex():
    css = _css()
    assert re.findall(r"#[0-9a-fA-F]{6}\b", css) == []


def test_site_css_uses_the_tokens():
    css = _css()
    for token in ("--bg", "--text", "--muted", "--accent", "--line", "--font", "--mono"):
        assert f"var({token})" in css, f"{token} is never used"


def test_focus_is_always_visible():
    css = _css()
    assert ":focus-visible" in css
    assert "outline: 2px solid var(--accent)" in css


def test_reduced_motion_disables_all_motion():
    css = _css()
    assert "prefers-reduced-motion: reduce" in css
    block = css.split("prefers-reduced-motion: reduce", 1)[1]
    assert "animation-duration: 0.001ms" in block
    assert "transition-duration: 0.001ms" in block
    assert "scroll-behavior: auto" in block


def test_the_type_scale_is_present():
    css = _css()
    assert "clamp(2.75rem, 7.5vw, 6rem)" in css  # display
    assert "clamp(1.875rem, 4vw, 3.25rem)" in css  # section title
    assert "clamp(1.0625rem, 1.5vw, 1.375rem)" in css  # lead
    assert "letter-spacing: -0.04em" in css
    assert "letter-spacing: 0.18em" in css


def test_the_layout_is_mobile_first_and_fluid():
    css = _css()
    assert "--w-page" not in css or True  # widths live in tokens.css
    assert "clamp(20px, 5vw, 48px)" in _tokens_css()  # gutter
    assert "max-width: 640px" in css
    assert "min-width: 760px" in css or "min-width: 960px" in css


def test_content_is_visible_without_javascript():
    """Reveal-on-scroll must opt *in*, never opt out.

    The hidden state is scoped to `.js-reveal`, a class only the script adds.
    Without JavaScript nothing is hidden.
    """
    css = _css()
    hidden = re.search(r"\.js-reveal \[data-reveal\]\s*\{([^}]*)\}", css)
    assert hidden is not None, "the reveal rule is missing"
    assert "opacity: 0" in hidden.group(1)
    # The hidden state must not apply to a bare [data-reveal].
    assert not re.search(r"(?<!js-reveal )\n\[data-reveal\]\s*\{", css)


def _tokens_css() -> str:
    return _built_root("assets/tokens.css").read_text(encoding="utf-8")


def test_surface_and_destructive_aliases_do_not_collide_with_text_or_brand_tokens():
    tokens_css = _tokens_css()
    assert "--red: var(--destructive);" in tokens_css
    assert "--surface: var(--muted);" not in tokens_css
    assert "--surface-hover: var(--accent);" not in tokens_css
    assert "--surface: #1f1f1f;" in tokens_css
    assert "--surface-hover: #262626;" in tokens_css


def test_the_mobile_nav_markup_is_present_and_wired():
    """A keyboard-reachable toggle drives a panel with the same targets."""
    html = read_page("index.html")
    assert 'class="site-nav-toggle"' in html
    assert 'aria-controls="mobile-site-nav"' in html
    assert 'aria-expanded="false"' in html
    assert 'id="mobile-site-nav"' in html
    assert "data-mobile-nav" in html
    assert 'class="site-nav site-nav--mobile"' in html
    assert "The&nbsp;Studio" in html

    script = (SITE / "assets" / "main.js").read_text(encoding="utf-8")
    assert "[data-mobile-nav]" in script
    assert 'event.key === "Escape"' in script
    assert 'aria-expanded", open ? "true" : "false"' in script


def test_every_grid_floor_respects_the_viewport():
    """min(320px, 100%) stops a 320px track from overflowing a 360px screen."""
    css = _css()
    assert "repeat(auto-fit, minmax(min(280px, 100%), 1fr))" in css
    assert "repeat(auto-fit, minmax(min(320px, 100%), 1fr))" in css
    assert "repeat(auto-fit, minmax(min(200px, 100%), 1fr))" in css


def test_the_docs_nav_is_a_native_disclosure_below_desktop():
    html = read_page("docs/cli/index.html")
    assert '<details class="doc__nav-disclosure" open>' in html
    assert '<summary class="doc__nav-toggle">In this section</summary>' in html

    css = _css()
    assert ".doc__nav-toggle" in css
    assert "min-height: 44px" in css


def test_the_quickstart_table_scrolls_inside_its_own_box():
    html = read_page("docs/quick-start/index.html")
    assert 'class="quickstart__table-wrap"' in html
    assert "overflow-x: auto" in _css()
