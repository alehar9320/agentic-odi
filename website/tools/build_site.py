"""Render the Agentic ODI site.

The site is static: this script turns the repository's own sources — the
Studio theme, the MCP tool contract, the connector catalog, the CLI registry,
the ODI schema, and the guides under ``docs/`` — into HTML, CSS, and JS.

Nothing here runs at request time. The output is generated on demand and by CI
at build time, and is never committed.

    uv run python website/tools/build_site.py --out _site       # write the site
    uv run python website/tools/build_site.py --check           # verify committed pages
    uv run python website/tools/build_site.py --check --out _site

The build fails, naming the page and the reference, when a page's local
``href``/``src`` does not resolve inside the output. ``--check`` writes nothing:
it verifies the pages the repository tracks against a fresh build, or, with
``--out``, compares that directory instead.
"""

from __future__ import annotations

import argparse
import html as html_module
import json
import posixpath
import re
import shutil
import sys
from functools import lru_cache
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any

import build_sample
import extract
import make_og
import markdown_render
from jinja2 import Environment, FileSystemLoader, StrictUndefined, select_autoescape

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS_DIR = ROOT / "scripts"
if str(SCRIPTS_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPTS_DIR))

from desktop_downloads import select_desktop_downloads  # noqa: E402

SITE = ROOT / "website"
TEMPLATES = SITE / "templates"
CONTENT = SITE / "content"
ASSETS = SITE / "assets"
OUT_DIR = SITE / "dist"
# Written into every output directory a successful build produces. A later
# build only cleans an existing non-empty directory when this marker is
# present, proving the builder itself owns what is about to be deleted.
BUILD_MARKER = ".agentic-odi-build"
# The committed sample page. It is rendered from its fixture by build_sample.py
# and served at /sample/ so the landing page's primary call to action points at
# a page that keeps working when the API is down.
SAMPLE_OUTPUT = "sample/index.html"
# The two pages that are deliberately self-contained - no shared shell, no
# network - keep the committed site card instead of a card of their own.
CARDLESS_PAGES = frozenset({"404.html", SAMPLE_OUTPUT})

# The generated pages the repository tracks, so a source edit that is not
# regenerated can be caught. Everything else the build writes is published at
# build time and never committed.
COMMITTED_OUTPUTS = (SAMPLE_OUTPUT,)

PAGES_URL = "https://alehar9320.github.io/agentic-odi/"

STUDIO_THEME = ROOT / "apps" / "studio" / "src" / "styles" / "theme.css"
MCP_SERVER_PY = ROOT / "apps" / "mcp-server" / "src" / "agentic_odi_mcp_server" / "mcp_server.py"
CONTRACT_PY = ROOT / "packages" / "core" / "src" / "agentic_odi_core" / "contract.py"
CATALOG_PY = ROOT / "packages" / "connectors" / "src" / "agentic_odi_connectors" / "catalog.py"
CLI_PY = ROOT / "apps" / "cli" / "src" / "agentic_odi_cli" / "cli.py"
CATALOG_TS = ROOT / "apps" / "studio" / "src" / "ui" / "catalog.ts"
ROADMAP_MD = ROOT / "docs" / "roadmap.md"
CORE_MODELS_PY = ROOT / "packages" / "core" / "src" / "agentic_odi_core" / "models.py"
SCHEMA_PY = ROOT / "packages" / "core" / "src" / "agentic_odi_core" / "schema.py"

SITE_NAME = "Agentic ODI"


def environment() -> Environment:
    """The Jinja environment. Autoescape is on for every template.

    Undefined variables are an error, not an empty string: a template slot that
    nothing fills is a broken page, and it must fail the build rather than
    render silently blank. ``StrictUndefined`` still honours an explicit
    ``default`` filter, so a deliberately optional value keeps working.
    """
    return Environment(
        loader=FileSystemLoader(TEMPLATES),
        autoescape=select_autoescape(["html", "xml"]),
        trim_blocks=True,
        lstrip_blocks=True,
        undefined=StrictUndefined,
    )


def _tokens_css() -> str:
    """The site's token file, generated from the Studio's own theme."""
    tokens = extract.read_tokens(STUDIO_THEME)
    easings = extract.read_easings(STUDIO_THEME)
    site_only = {
        "--bg-sunken": "#060709",
        "--accent-ink": "#0a0b0e",
        "--glass": "rgba(255, 255, 255, 0.045)",
        "--glass-blur": "blur(20px) saturate(180%)",
        "--hairline": "inset 0 1px 0 rgba(255, 255, 255, 0.06)",
        "--shadow-deep": "0 40px 120px -20px rgba(0, 0, 0, 0.85)",
        "--r-sm": "8px",
        "--r-md": "12px",
        "--r-lg": "16px",
        "--r-xl": "22px",
        "--r-pill": "999px",
        "--w-page": "1200px",
        "--w-wide": "1440px",
        "--w-prose": "68ch",
        "--gutter": "clamp(20px, 5vw, 48px)",
        "--section-y": "clamp(96px, 13vw, 200px)",
    }

    def block(pairs: dict[str, str]) -> str:
        body = "\n".join(f"  {name}: {value};" for name, value in pairs.items())
        return f":root {{\n{body}\n}}"

    # The light theme is a token swap, nothing else: style.css never names a
    # colour, so overriding the palette here is all a new theme needs. It is
    # the Studio palette rotated onto a paper background, with accents darkened
    # enough to keep their contrast against white.
    light = {
        "--bg": "#f7f8fb",
        "--bg-raised": "#ffffff",
        "--bg-sunken": "#eef0f6",
        "--text": "#12131a",
        "--muted": "#555b68",
        "--faint": "#6b7280",
        "--accent": "#4f46e5",
        "--accent-strong": "#4338ca",
        "--accent-ink": "#ffffff",
        "--green": "#15803d",
        "--amber": "#b45309",
        "--red": "#c10007",
        "--line": "rgba(18, 19, 26, 0.1)",
        "--line-strong": "rgba(18, 19, 26, 0.18)",
        "--surface": "rgba(18, 19, 26, 0.035)",
        "--surface-hover": "rgba(18, 19, 26, 0.07)",
        "--glass": "rgba(255, 255, 255, 0.72)",
        "--hairline": "inset 0 1px 0 rgba(255, 255, 255, 0.9)",
        "--shadow-deep": "0 40px 120px -20px rgba(18, 19, 26, 0.18)",
    }

    def themed_block(selector: str, pairs: dict[str, str]) -> str:
        body = "\n".join(f"  {name}: {value};" for name, value in pairs.items())
        return f"{selector} {{\n{body}\n}}"

    legacy_aliases = {
        "--bg": "var(--background)",
        "--bg-raised": "var(--card)",
        "--text": "var(--foreground)",
        "--muted": "var(--muted-foreground)",
        "--faint": "var(--muted-foreground)",
        "--accent": "var(--primary)",
        "--accent-strong": "var(--primary-strong)",
        "--green": "var(--success)",
        "--amber": "var(--warning)",
        "--red": "var(--destructive)",
        "--line": "var(--border)",
        "--line-strong": "var(--border-strong)",
        "--surface": tokens["--muted"],
        "--surface-hover": tokens["--accent"],
        "--font": "var(--font-sans)",
        "--mono": "var(--font-mono)",
    }

    return (
        "\n\n".join(
            [
                "/* Generated from apps/studio/src/styles/theme.css. Do not edit by hand. */",
                block({**tokens, **legacy_aliases}),
                block(easings),
                block(site_only),
                themed_block(':root[data-theme="light"]', light),
            ]
        )
        + "\n"
    )


def _formula_parts() -> tuple[str, str]:
    """The opportunity formula, split into its base term and its gap term.

    The formula is read from the core module, never typed here. Splitting it
    lets the page highlight the gap term without maintaining a second copy of
    the expression — and if the core changes shape, the build fails loudly
    instead of quietly publishing a stale equation.
    """
    source = extract.read_odi_formula(CORE_MODELS_PY)
    match = re.fullmatch(
        r"\s*importance\s*\+\s*(max\(\s*importance\s*-\s*satisfaction\s*,\s*0\s*\))\s*",
        source,
    )
    if not match:
        raise ValueError(f"the opportunity formula has an unexpected shape: {source!r}")
    return "importance", match.group(1)


def _signature(tool: dict[str, Any]) -> str:
    """A tool's signature, the way the MCP server declares it."""
    parts = []
    for param in tool["params"]:
        text = param["name"]
        if param["annotation"]:
            text += f": {param['annotation']}"
        if param["default"] is not None:
            text += f" = {param['default']}"
        parts.append(text)
    return f"{tool['name']}({', '.join(parts)})"


def _works_today(
    tools: list[dict[str, Any]],
    cards: list[dict[str, str]],
    connectors: list[dict[str, Any]],
) -> list[str]:
    """What the product actually does today.

    The counts are read from the source; the sentences are editorial.
    """
    return [
        f"{len(tools)} MCP tools over jobs, steps, desired outcomes, customer outcomes, and evidence.",
        f"{len(cards)} agent-composed surfaces, from a closed catalog the studio owns.",
        f"{len(connectors)} connector presets — Notion, Gong, PostHog, Linear, GitHub, and more.",
        "A local-first CLI: full entity CRUD, interactive chat, `schema`, and `score`.",
        "A SQLite store, so the data outlives the session.",
        "The Living Studio, as a web app and as a Tauri desktop app.",
        "A hosted MCP server, for testing and verifying MCP over the wire.",
        "A hosted Studio on Cloudflare Workers.",
    ]


def _load_json(name: str) -> Any:
    import json

    path = CONTENT / name
    if not path.is_file():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def _with_desktop_downloads(landing: dict[str, Any]) -> dict[str, Any]:
    """Attach the release's real desktop downloads to the landing context.

    The landing page must show the desktop assets a release actually published,
    so its downloads come from ``website/content/desktop_downloads.json`` and not
    from the hand-written content file.
    """
    snapshot = _load_json("desktop_downloads.json")
    version = snapshot.get("version", "")
    assets = snapshot.get("assets", [])
    selected = select_desktop_downloads(version, assets)
    run = dict(landing.get("run") or {})
    run["desktop_downloads"] = selected["entries"]
    run["desktop_missing_note"] = selected["missing_note"]
    return {**landing, "run": run}


def _page_context(**extra: Any) -> dict[str, Any]:
    """The context every page receives."""
    context: dict[str, Any] = {
        "site_name": SITE_NAME,
        "pages_url": PAGES_URL,
        "depth": 0,
        "prefix": "",
        "year": "2026",
    }
    context.update(extra)
    return context


def _flat_guides(nav: dict[str, Any]) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    """Every guide, in navigation order, with its group."""
    return [(group, guide) for group in nav.get("groups", []) for guide in group.get("guides", [])]


def _compact_markup(html: str) -> str:
    """Drop whitespace between tags, leaving code blocks byte-identical.

    The MCP reference is generated: one section per tool, one row per argument.
    The template is already terse, but the blank lines and indentation between
    block elements are still a kilobyte of bytes no reader sees. Preformatted
    regions keep their exact whitespace, because there it is content. Every
    other segment follows the same block-aware policy as ``compact_html``
    (``_collapse``): whitespace between block tags goes, rendered inline
    spacing stays -- a regex over ``>\\s+<`` cannot tell the two apart.
    """
    parts = re.split(r"(<pre\b[\s\S]*?</pre>|<code\b[\s\S]*?</code>)", html)
    return "".join(
        part if index % 2 else _collapse(part) for index, part in enumerate(parts)
    ).strip()


def _guide_body(
    env: Environment,
    guide: dict[str, Any],
    context: dict[str, Any],
    link_map: dict[str, str],
) -> tuple[str, list[dict[str, str]], str | None]:
    """A guide's rendered body, its table of contents, and its own title.

    A guide with a ``source`` is rendered from the repository's markdown. The
    two without one — the quick start and the MCP reference — are generated,
    because they are joins the repository cannot express.
    """
    slug = guide["slug"]

    if slug == "quick-start":
        body = env.get_template("_quick_start.html").render(**context)
        return body, [], None

    if slug == "mcp":
        body = _compact_markup(env.get_template("_mcp_reference.html").render(**context))
        return body, [], None

    if slug == "odi-schema":
        body = _compact_markup(env.get_template("_odi_schema.html").render(**context))
        return body, [], None

    source = guide.get("source")
    if not source:
        return "", [], None

    path = ROOT / source
    if not path.is_file():
        raise FileNotFoundError(f"the guide {source} does not exist")
    raw, title = markdown_render.take_title(markdown_render.read_guide(path))
    if slug in {"assistant-ui-ledger", "studio"}:
        scripts_dir = str(ROOT / "scripts")
        if scripts_dir not in sys.path:
            sys.path.insert(0, scripts_dir)
        import assistant_ui_ledger

        entries, load_errors = assistant_ui_ledger.load_entries(ROOT)
        validation_issues = assistant_ui_ledger.validate_entries(entries, root=ROOT)
        if load_errors or validation_issues:
            raise ValueError(
                f"invalid assistant-ui ledger entries: {load_errors + validation_issues}"
            )
        if slug == "assistant-ui-ledger":
            raw = raw.rstrip() + "\n\n" + assistant_ui_ledger.render_ledger_markdown(entries)
        elif slug == "studio":
            marker = "<!-- BUILD_TIME: living-studio-projection -->"
            if marker not in raw:
                raise ValueError(f"{source} is missing {marker!r}")
            raw = raw.replace(marker, assistant_ui_ledger.render_projection_markdown(entries))
    body = markdown_render.render(
        raw,
        source_path=source,
        link_map=link_map,
        page_path=f"docs/{slug}/index.html",
    )
    if slug == "connectors":
        # The guide explains how presets work; the catalog decides which ones
        # exist. Append the generated reference so a new preset is documented
        # by the build rather than by someone remembering to edit the guide.
        body += env.get_template("_connector_reference.html").render(**context)
    return body, markdown_render.headings(body), title


def _render_docs(env: Environment, nav: dict[str, Any], context: dict[str, Any]) -> dict[str, str]:
    """Every docs page, keyed by its path relative to the site root."""
    guides = _flat_guides(nav)
    rendered: dict[str, str] = {}
    link_map = {
        guide["source"]: f"docs/{guide['slug']}/index.html"
        for _, guide in guides
        if guide.get("source")
    }

    for index, (group, guide) in enumerate(guides):
        slug = guide["slug"]
        output = f"docs/{slug}/index.html"
        page_context = dict(context)
        page_context["nav"] = nav
        page_context["page"] = {
            "title": guide["title"],
            "description": guide.get("blurb", ""),
            "path": output,
            "depth": 2,
            "slug": slug,
            "group_title": group["title"],
            "blurb": guide.get("blurb", ""),
            "previous": guides[index - 1][1] if index else None,
            "next": guides[index + 1][1] if index + 1 < len(guides) else None,
        }
        body, toc, own_title = _guide_body(env, guide, page_context, link_map)
        if own_title:
            # The guide's own top-level heading is its title.
            page_context["page"]["title"] = own_title
        page_context["page"]["body"] = body
        page_context["page"]["has_diagram"] = 'class="mermaid"' in body
        page_context["page"]["toc"] = toc
        page_context["prefix"] = "../../"
        rendered[output] = env.get_template("doc.html").render(**page_context)

    return rendered


def _render_docs_index(env: Environment, nav: dict[str, Any], context: dict[str, Any]) -> str:
    """The hub index: every guide, grouped by the job it does."""
    page_context = dict(context)
    page_context["nav"] = nav
    page_context["page"] = {
        "title": "Documentation",
        "description": (
            "Every guide, the CLI reference, the connector catalog, and the full "
            "MCP tool reference."
        ),
        "path": "docs/index.html",
        "depth": 1,
        "slug": "",
        "group_title": "Documentation",
        "blurb": "",
        "previous": None,
        "next": None,
        "body": "",
        "toc": [],
    }
    page_context["prefix"] = "../"
    return env.get_template("docs_index.html").render(**page_context)


def _render_pages(env: Environment) -> dict[str, str]:
    """Render every page, returning output path -> HTML."""
    landing = _load_json("landing.json")
    landing = _with_desktop_downloads(landing)
    demo = _load_json("demo.json")
    nav = _load_json("nav.json")
    connectors = extract.read_connectors(CATALOG_PY)
    tools = extract.read_tools(MCP_SERVER_PY, CONTRACT_PY)
    cards = extract.read_catalog_cards(CATALOG_TS)
    roadmap_pending = extract.read_roadmap_pending(ROADMAP_MD)
    odi_schema = extract.read_odi_schema(SCHEMA_PY)
    formula_base, formula_gap = _formula_parts()

    context = _page_context(
        page={
            "title": SITE_NAME,
            "description": "",
            "path": "index.html",
            "depth": 0,
        },
        landing=landing,
        content=landing,
        demo=demo,
        nav=nav,
        connectors=connectors,
        connector_areas=extract.group_connectors_by_area(connectors),
        tools=tools,
        tool_by_name={tool["name"]: tool for tool in tools},
        tool_signatures={tool["name"]: _signature(tool) for tool in tools},
        catalog_cards=cards,
        odi_schema=odi_schema,
        odi_schema_json=json.dumps(odi_schema, indent=1, sort_keys=True),
        works_today=_works_today(tools, cards, connectors),
        roadmap_pending=roadmap_pending,
        formula_base=formula_base,
        formula_gap=formula_gap,
    )

    rendered: dict[str, str] = {}

    landing_context = dict(context)
    landing_context["page"] = {
        "title": f"{SITE_NAME} — Ground agents in verified customer outcomes",
        "description": (
            "An MCP server that hands your agents verified customer outcomes, "
            "and the evidence behind them."
        ),
        "path": "index.html",
        "depth": 0,
    }
    rendered["index.html"] = env.get_template("landing.html").render(**landing_context)

    rendered["docs/index.html"] = _render_docs_index(env, nav, context)
    rendered.update(_render_docs(env, nav, context))

    # The sample workspace is generated from its own fixture, not from the
    # docs pipeline. Re-render it here so the site always serves a page that
    # agrees with website/content/sample-study.json.
    rendered[SAMPLE_OUTPUT] = build_sample.render()

    not_found = env.get_template("404.html").render(**context)
    rendered["404.html"] = not_found

    return rendered


# A page's own words for its card: the title the share target reads, the part of
# the site it belongs to, and the one number the page actually renders.
_CARD_META = re.compile(r'(<meta (?:property="og:image"|name="twitter:image") content=")[^"]*(")')
_STAT_VALUE = re.compile(r'<span class="statline__value">(.*?)</span>', re.DOTALL)
_LEDE_FIGURE = re.compile(r'<p class="doc__lede">\s*([0-9][0-9,]* tools)\.')


class MissingCardError(RuntimeError):
    """A page would ship without the card it advertises."""


@lru_cache(maxsize=1)
def _guide_groups() -> dict[str, str]:
    """Guide page path -> the title of the nav group it sits under."""
    nav = _load_json("nav.json")
    return {
        f"docs/{guide['slug']}/index.html": group["title"]
        for group in nav.get("groups", [])
        for guide in group.get("guides", [])
    }


def page_title(html: str) -> str:
    """A page's own title, as it advertises it to a share target."""
    match = re.search(r'<meta property="og:title" content="([^"]*)"', html)
    return html_module.unescape(match.group(1)) if match else SITE_NAME


def page_section(page_path: str) -> str:
    """The part of the site a page belongs to, in the words the page uses."""
    if page_path == "index.html":
        return SITE_NAME
    if page_path == "docs/index.html":
        return "Documentation"
    return _guide_groups().get(page_path, "Documentation")


def page_figure(page_path: str, html: str) -> str | None:
    """The one number this page renders, or ``None``.

    A card may only repeat a figure the page itself displays, so the claim is
    read back out of the built HTML rather than authored here. A page with
    nothing to show gets no number at all - never a ``0`` standing in for one.
    """
    stat = _STAT_VALUE.search(html)
    if stat:
        number = re.match(r"[0-9][0-9,]*%?", _plain_text(stat.group(1)))
        return number.group(0) if number else None
    lede = _LEDE_FIGURE.search(html)
    return lede.group(1) if lede else None


def og_plan(pages: list[str]) -> dict[str, str]:
    """Every page's card path, assigned by :func:`make_og.card_names`."""
    return make_og.card_names(pages)


def _point_at_card(html: str, url: str) -> tuple[str, int]:
    """Rewrite the two card tags to ``url``, reporting how many were found."""
    return _CARD_META.subn(lambda match: f"{match.group(1)}{url}{match.group(2)}", html)


def _attach_cards(rendered: dict[str, str]) -> tuple[dict[str, str], dict[str, bytes]]:
    """Return the site's HTML with each page pointing at its own card, plus the PNGs.

    The page list is the build's own, so a page missing from the plan is a bug
    in the plan, not a page to skip: the build fails rather than ship a stale or
    absent image. Standalone pages keep the committed site card.
    """
    pages = sorted(name for name in rendered if name not in CARDLESS_PAGES)
    plan = og_plan(pages)
    html_pages: dict[str, str] = {
        name: html for name, html in rendered.items() if name in CARDLESS_PAGES
    }
    cards: dict[str, bytes] = {}
    for page in pages:
        card = plan.get(page)
        if card is None:
            raise MissingCardError(f"{page} has no card in the plan")
        html = rendered[page]
        cards[card] = make_og.render_card(
            page_title(html), page_section(page), page_figure(page, html)
        )
        html, hits = _point_at_card(html, f"{PAGES_URL}{card}")
        if hits != 2:
            raise MissingCardError(f"{page} carries {hits} card tags, expected 2")
        html_pages[page] = html
    return html_pages, cards


def _page_url(name: str) -> str:
    """A page's path relative to the site root, without a leading slash."""
    if name == "index.html":
        return ""
    return name[: -len("index.html")]


def _page_sections() -> dict[str, str]:
    """Each page's section label, from the nav groups.

    A card's chip names the section the page belongs to. The nav is the one
    place that already groups the guides, so the label comes from there rather
    than from a second list that would drift.
    """
    nav = _load_json("nav.json")
    sections: dict[str, str] = {}
    for group in nav.get("groups", []):
        for guide in group.get("guides", []):
            sections[f"docs/{guide['slug']}/index.html"] = group["title"]
    sections["index.html"] = "Overview"
    sections["docs/index.html"] = "Documentation"
    return sections


def _search_entry(name: str, page: str) -> dict[str, str]:
    """One search-index entry: a page's title, path, and description."""
    heading = re.search(r"<h1[^>]*>(.*?)</h1>", page, re.DOTALL)
    title = _plain_text(heading.group(1)) if heading else SITE_NAME
    description = re.search(r'<meta\s+name="description"\s+content="([^"]*)"', page)
    excerpt = html_module.unescape(description.group(1)) if description else ""
    return {"title": title, "url": _page_url(name), "excerpt": excerpt}


def _plain_text(fragment: str) -> str:
    """A fragment's visible text, with tags and entities resolved."""
    text = html_module.unescape(re.sub(r"<[^>]+>", "", fragment))
    return re.sub(r"\s+", " ", text).strip()


def _search_index(rendered: dict[str, str]) -> str:
    """The client-side search index, built from the pages themselves.

    Paths are relative to the site root so the same index works under the
    project site's subpath and under a pull-request preview.
    """
    entries = [
        _search_entry(name, page) for name, page in sorted(rendered.items()) if name != "404.html"
    ]
    return json.dumps(entries, indent=2, ensure_ascii=False) + "\n"


def _sitemap(urls: list[str]) -> str:
    entries = "\n".join(f"  <url><loc>{PAGES_URL.rstrip('/')}{url}</loc></url>" for url in urls)
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
        f"{entries}\n"
        "</urlset>\n"
    )


def _robots() -> str:
    return f"User-agent: *\nAllow: /\n\nSitemap: {PAGES_URL}sitemap.xml\n"


# Whitespace between two block-level tags is never rendered, and a guide with a
# 154-row table spends kilobytes on indentation no reader sees. The build drops
# that whitespace and leaves every byte a reader can see exactly where it was.
_PROTECTED_BLOCKS = re.compile(
    r"<(?P<tag>pre|textarea|script|style)\b[^>]*>.*?</(?P=tag)>", re.DOTALL | re.IGNORECASE
)
_BLOCK_TAGS = frozenset(
    "address article aside blockquote body dd details div dl dt fieldset "
    "figcaption figure footer form h1 h2 h3 h4 h5 h6 head header hr html li "
    "main nav ol p section summary table tbody td tfoot th thead tr ul".split()
)
_TAG_SPLIT = re.compile(r"(<[^>]*>)")
_CLOSING_TAG = re.compile(r"</([a-zA-Z0-9]+)")
_OPENING_TAG = re.compile(r"<([a-zA-Z0-9]+)")


def _tag_name(markup: str) -> str | None:
    """The element a tag opens or closes, lowercased."""
    match = _CLOSING_TAG.match(markup) or _OPENING_TAG.match(markup)
    return match.group(1).lower() if match else None


def _collapse(segment: str) -> str:
    """Drop whitespace between two block-level tags; keep inline spacing.

    A run of whitespace between two block-level tags renders as nothing, so it
    is removed outright. Any other run becomes one space when it spans a line,
    which is what a browser would have shown anyway.
    """
    parts = _TAG_SPLIT.split(segment)
    for index, part in enumerate(parts):
        if not part or part.startswith("<") or not part.isspace():
            continue
        previous = parts[index - 1] if index else ""
        following = parts[index + 1] if index + 1 < len(parts) else ""
        before = _tag_name(previous) if previous.startswith("<") else None
        after = _tag_name(following) if following.startswith("<") else None
        if before in _BLOCK_TAGS and after in _BLOCK_TAGS:
            # Between two block-level tags: nothing renders between them.
            parts[index] = ""
        elif before in _BLOCK_TAGS and not previous.startswith("</"):
            # A block's first child: a browser drops whitespace at a line start.
            parts[index] = ""
        elif after in _BLOCK_TAGS and following.startswith("</"):
            # A block's last child: and whitespace at a line end.
            parts[index] = ""
        elif "\n" in part:
            parts[index] = " "
    return "".join(parts)


def compact_html(html: str) -> str:
    """The page with the whitespace a reader never sees removed.

    ``<pre>``, ``<textarea>``, ``<script>`` and ``<style>`` keep every byte: their
    whitespace is content, and a code sample that lost its indentation would be
    a lie. Elsewhere, whitespace between two block-level tags is dropped and any
    other whitespace spanning a line becomes one space.
    """
    pieces: list[str] = []
    cursor = 0
    for match in _PROTECTED_BLOCKS.finditer(html):
        pieces.append(_collapse(html[cursor : match.start()]).strip())
        pieces.append(match.group(0))
        cursor = match.end()
    pieces.append(_collapse(html[cursor:]).strip())
    return "".join(pieces).strip() + "\n"


def _tree(root: Path) -> dict[str, bytes]:
    """Every file under a directory, keyed by its relative path.

    The root build marker is excluded: it records ownership for the
    clean-before-build guard, it is not site content, so check-mode
    comparisons stay byte-identical to the rendered files.
    """
    if not root.is_dir():
        return {}
    tree: dict[str, bytes] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        relative = path.relative_to(root).as_posix()
        if relative != BUILD_MARKER:
            tree[relative] = path.read_bytes()
    return tree


def _assert_safe_out_dir(out_dir: Path) -> Path:
    """Resolve ``out_dir`` and refuse deletions the builder must never do.

    Recursive deletion is only legitimate for a directory the builder
    owns. Protected locations (repo root and ancestors, the website
    source tree except the designated ``dist`` output, the cwd and
    ancestors, home, filesystem root) and symlinks or non-directory
    targets are refused outright, as is any non-empty directory without
    the build marker. Empty or not-yet-existing directories are fine.
    """
    if out_dir.is_symlink():
        raise ValueError(f"output directory {out_dir} must not be a symlink")
    resolved = out_dir.resolve()
    root = ROOT.resolve()
    site = SITE.resolve()
    cwd = Path.cwd().resolve()
    home = Path.home().resolve()
    if (
        resolved in {root, site, cwd, home}
        or resolved == resolved.parent
        or resolved in root.parents
        or resolved in cwd.parents
    ):
        raise ValueError(
            f"refusing to delete {resolved}: refusing to build into a protected location "
            "(repo root/ancestor, website source, cwd/ancestor, or home); choose a fresh --out directory"
        )
    if site in resolved.parents and resolved != OUT_DIR.resolve():
        raise ValueError(
            f"refusing to delete {resolved}: inside the website source tree; "
            f"only {OUT_DIR} may be cleaned"
        )
    if resolved.exists():
        if not resolved.is_dir():
            raise ValueError(
                f"refusing to delete {resolved}: output path exists and is not a directory"
            )
        marker = resolved / BUILD_MARKER
        if any(resolved.iterdir()) and (not marker.is_file() or marker.is_symlink()):
            raise ValueError(
                f"refusing to delete non-empty directory {resolved} without a {BUILD_MARKER} marker: "
                "it was not produced by this builder. Remove it manually or choose a fresh --out directory"
            )
    return resolved


# A local link or asset reference in generated HTML. Absolute URLs, fragments,
# and non-fetching schemes are external by definition and are out of scope.
_LOCAL_REFERENCE = re.compile(r"""(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)')""", re.IGNORECASE)
_EXTERNAL_PREFIXES = ("http://", "https://", "//", "mailto:", "tel:", "data:", "javascript:")


def _is_external(reference: str) -> bool:
    return reference.startswith(_EXTERNAL_PREFIXES) or reference.startswith("#")


def _resolve_reference(page: str, reference: str) -> str | None:
    """The output path a page's reference points at, or None when external.

    Directory references resolve to their ``index.html``, exactly as a static
    host would serve them.
    """
    target = reference.split("#", 1)[0].split("?", 1)[0].strip()
    if not target or _is_external(target):
        return None
    if target.startswith("/"):
        resolved = posixpath.normpath(target).lstrip("/")
    else:
        base = posixpath.dirname(page)
        resolved = (
            posixpath.normpath(posixpath.join(base, target)) if base else posixpath.normpath(target)
        )
    if target.endswith("/"):
        resolved = posixpath.normpath(posixpath.join(resolved, "index.html"))
    return resolved


def _broken_references(files: dict[str, bytes]) -> list[tuple[str, str]]:
    """Every ``(page, reference)`` whose local target is not in the output.

    A page that links to a stylesheet the build never wrote, or to a sibling
    page that does not exist, is broken even though it renders. Naming the page
    and the reference is what makes the failure actionable.
    """
    available = set(files)
    broken: list[tuple[str, str]] = []
    for name, data in sorted(files.items()):
        if not name.endswith(".html"):
            continue
        page = data.decode("utf-8")
        for match in _LOCAL_REFERENCE.finditer(page):
            reference = match.group(1) or match.group(2) or ""
            target = _resolve_reference(name, reference)
            if target is None or target.startswith(".."):
                if target is not None:
                    broken.append((name, reference))
                continue
            if target not in available:
                broken.append((name, reference))
    return broken


def _reference_violations(files: dict[str, bytes]) -> list[str]:
    """The failure lines for every reference that does not resolve."""
    return [
        f"{page} references {reference!r}, which is not in the build output"
        for page, reference in _broken_references(files)
    ]


def _render_site() -> dict[str, bytes]:
    """Every file a fresh build produces, keyed by its path from the site root."""
    env = environment()
    rendered = _render_pages(env)
    html_pages, cards = _attach_cards(rendered)

    # The committed sample page has a twin on disk that a test compares byte for
    # byte, so it ships exactly as build_sample.py rendered it. Cards are the
    # only bytes that never go through the compactor.
    files: dict[str, bytes] = {
        name: (html if name == SAMPLE_OUTPUT else compact_html(html)).encode("utf-8")
        for name, html in html_pages.items()
    }
    files.update(cards)
    urls = ["/"]
    for name in sorted(rendered):
        if name in {"index.html", "404.html"}:
            continue
        urls.append("/" + name[: -len("index.html")])
    files["sitemap.xml"] = _sitemap(urls).encode("utf-8")
    files["robots.txt"] = _robots().encode("utf-8")
    files["search-index.json"] = _search_index(rendered).encode("utf-8")
    files["assets/tokens.css"] = _tokens_css().encode("utf-8")

    for asset in sorted(ASSETS.rglob("*")):
        if asset.is_file():
            files[f"assets/{asset.relative_to(ASSETS).as_posix()}"] = asset.read_bytes()
    return files


def _fail_on_broken_references(files: dict[str, bytes]) -> None:
    violations = _reference_violations(files)
    if violations:
        print("The built site has broken references:", file=sys.stderr)
        for line in violations:
            print(f"  {line}", file=sys.stderr)
        raise SystemExit(1)


def _validate_output_paths(files: dict[str, bytes], out_dir: Path) -> Path:
    """Resolve ``out_dir`` and refuse any rendered name that could escape it."""
    if out_dir.is_symlink():
        raise ValueError(f"output directory {out_dir} must not be a symlink")
    resolved_out = out_dir.resolve()
    for name in files:
        if (
            not name
            or "\x00" in name
            or "\\" in name
            or PurePosixPath(name).is_absolute()
            or PureWindowsPath(name).is_absolute()
            or PureWindowsPath(name).drive
            or any(part in {"", ".", ".."} for part in name.split("/"))
        ):
            raise ValueError(f"rendered file {name!r} escapes the output directory {resolved_out}")
        target = (resolved_out / name).resolve()
        if target == resolved_out or not target.is_relative_to(resolved_out):
            raise ValueError(f"rendered file {name!r} escapes the output directory {resolved_out}")
    return resolved_out


def build(out_dir: Path, *, check: bool = False) -> int:
    """Render the site into ``out_dir``.

    With ``check=True`` nothing is written: ``out_dir`` is compared against a
    fresh render and the process exits non-zero when they differ. Every build
    also refuses to emit a page whose local ``href``/``src`` does not resolve
    inside the output.
    """
    out_dir = Path(out_dir)
    files = _render_site()
    _fail_on_broken_references(files)
    # Containment pre-pass, before anything is checked, deleted, or written:
    # every rendered name must stay strictly inside the output directory.
    resolved_out = _validate_output_paths(files, out_dir)

    if check:
        committed = _tree(resolved_out)
        stale = sorted(
            name for name in set(committed) | set(files) if committed.get(name) != files.get(name)
        )
        if stale:
            print("The built site is out of date. Run: build_site.py", file=sys.stderr)
            for name in stale:
                print(f"  {name}", file=sys.stderr)
            raise SystemExit(1)
        return len(files)

    safe_out = _assert_safe_out_dir(out_dir)
    if safe_out.exists():
        shutil.rmtree(safe_out)
    safe_out.mkdir(parents=True, exist_ok=True)
    for name, data in files.items():
        path = safe_out / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
    (safe_out / BUILD_MARKER).write_text("agentic-odi website build output\n", encoding="utf-8")
    return len(files)


def check_committed(site: Path = SITE) -> int:
    """Fail when a committed generated page differs from a fresh build.

    Only the pages the repository actually tracks are compared: the rest of the
    site is written at build time and never committed, so it has nothing to
    drift from. Editing a source without regenerating its page fails here, and
    the message names the page to rebuild.
    """
    site = Path(site)
    files = _render_site()
    _fail_on_broken_references(files)

    stale: list[str] = []
    for name in COMMITTED_OUTPUTS:
        committed = site / name
        if not committed.is_file() or committed.read_bytes() != files.get(name):
            stale.append(name)
    if stale:
        print("A committed page is out of date. Regenerate it:", file=sys.stderr)
        for name in stale:
            print(f"  {name}", file=sys.stderr)
        raise SystemExit(1)
    return len(files)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--out",
        type=Path,
        default=None,
        help="where to write the site (default: website/dist)",
    )
    parser.add_argument(
        "--check",
        action="store_true",
        help=(
            "write nothing: fail on a broken local reference and on a generated "
            "page that drifted from its source. With --out, compare that "
            "directory against a fresh build instead of the committed pages."
        ),
    )
    args = parser.parse_args(argv)

    if args.check:
        if args.out is not None:
            count = build(args.out, check=True)
            print(f"The built site is up to date ({count} files).")
        else:
            count = check_committed()
            print(f"The committed pages are up to date ({count} files built).")
        return 0

    out = args.out if args.out is not None else OUT_DIR
    count = build(out)
    print(f"Built {count} files into {out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
