"""The site must agree with the code it documents.

These are the drift alarms. If a tool is added to the MCP server, a
connector preset to the catalog, or a command to the CLI, the site's
reference pages must change with it — and CI fails if they do not.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

import build_sample
import build_site
import extract
import pytest
from site_support import (
    CATALOG_PY,
    CATALOG_TS,
    CLI_PY,
    CONTRACT_PY,
    MCP_SERVER_PY,
    ROADMAP_MD,
    SCHEMA_PY,
    SITE,
    read_page,
)


def test_site_tool_list_matches_the_contract():
    tools = extract.read_tools(MCP_SERVER_PY, CONTRACT_PY)
    html = read_page("docs/mcp/index.html")
    for tool in tools:
        assert f'id="tool-{tool["name"]}"' in html, f"{tool['name']} is missing from the site"


def test_every_tool_has_a_written_purpose():
    """No tool falls back to "See the MCP server source for details." on the site."""
    tools = extract.read_tools(MCP_SERVER_PY, CONTRACT_PY)
    undescribed = [tool["name"] for tool in tools if "See the MCP server source" in tool["purpose"]]
    assert not undescribed, f"tools without a one-line purpose: {undescribed}"


def test_the_integration_guide_lists_every_tool():
    tools = extract.read_tools(MCP_SERVER_PY, CONTRACT_PY)
    html = read_page("docs/integration/index.html")
    for tool in tools:
        assert f"<code>{tool['name']}</code>" in html, (
            f"{tool['name']} is missing from the integration guide"
        )


def test_the_integration_guide_hides_its_generation_markers():
    """The markers a tool writes into the guide are comments, not visible text."""
    html = read_page("docs/integration/index.html")
    assert "BEGIN GENERATED" not in html
    assert "END GENERATED" not in html


def test_every_tool_signature_on_the_site_is_the_real_one():
    tools = extract.read_tools(MCP_SERVER_PY, CONTRACT_PY)
    html = read_page("docs/mcp/index.html")
    for tool in tools:
        expected = tool["name"] + "("
        assert expected in html
        for param in tool["params"]:
            assert param["name"] in html


def test_tool_reference_does_not_repeat_defaults_outside_the_signature():
    html = read_page("docs/mcp/index.html")

    assert "<th>Default</th>" not in html
    assert "allow_empty_job_map: bool = False" in html


def test_site_connector_list_matches_the_catalog():
    presets = extract.read_connectors(CATALOG_PY)
    html = read_page("index.html")
    for preset in presets:
        assert f'id="connector-{preset["id"]}"' in html, f"{preset['id']} is missing from the site"


def test_site_cli_commands_match_the_registry():
    commands = extract.read_cli(CLI_PY)
    assert commands, "no CLI commands were found"
    html = read_page("docs/cli/index.html")
    for command in commands:
        assert command["name"] in html, f"{command['name']} is missing from the site"


def test_the_catalog_cards_on_the_site_match_the_studio():
    cards = extract.read_catalog_cards(CATALOG_TS)
    html = read_page("index.html")
    for card in cards:
        assert card["type"] in html, f"{card['type']} is missing from the site"


def test_the_roadmap_page_is_rendered_from_the_repository():
    # Markdown turns inline code and bold into tags; compare visible text.
    html = read_page("docs/roadmap/index.html")
    text = re.sub(r"<[^>]+>", "", html)
    # Every item in the repository is an item on the site, shipped or queued.
    for line in ROADMAP_MD.read_text(encoding="utf-8").splitlines():
        stripped = line.strip()
        if stripped.startswith(("- [x]", "- [ ]")):
            title = stripped[5:].strip().split("**")[1].replace("`", "")
            assert title in text, f"{title!r} is missing from the roadmap page"


def test_the_site_advertises_no_retired_capability():
    # These names once appeared in the site copy and described nothing that
    # shipped. If one comes back, it must come with a real surface first.
    retired = ("Causal Lineage", "Streamlit", "background event simulator")
    pages = [read_page("index.html"), read_page("docs/roadmap/index.html")]
    for page in pages:
        lowered = page.lower()
        for claim in retired:
            assert claim.lower() not in lowered, f"the site still claims {claim!r}"


def test_the_landing_counts_match_the_source():
    tools = extract.read_tools(MCP_SERVER_PY, CONTRACT_PY)
    connectors = extract.read_connectors(CATALOG_PY)
    cards = extract.read_catalog_cards(CATALOG_TS)
    text = read_page("index.html")
    assert f"{len(tools)} MCP tools" in text
    assert f"{len(cards)} agent-composed surfaces" in text
    assert f"{len(connectors)} connector presets" in text


def test_the_odi_schema_on_the_site_matches_the_core():
    schema = extract.read_odi_schema(SCHEMA_PY)
    html = read_page("docs/odi-schema/index.html")
    assert 'id="odi-schema"' in html
    for entity in schema:
        assert entity in html, f"{entity} is missing from the schema on the site"


def test_every_guide_in_the_navigation_exists_on_disk():
    nav = json.loads((SITE / "content" / "nav.json").read_text(encoding="utf-8"))
    for group in nav["groups"]:
        for guide in group["guides"]:
            source = guide.get("source")
            if source:
                assert (SITE.parents[0] / source).is_file(), f"{source} does not exist"
            page = read_page(f"docs/{guide['slug']}/index.html")
            assert "<h1" in page


def test_the_docs_list_every_connector_preset_with_a_health_endpoint():
    # The connectors guide is the page a reader lands on when they want a
    # preset; the catalog is the code that decides which presets exist. The
    # page must name every preset and the endpoint that checks its health, or
    # a preset can ship without anyone being able to discover it.
    presets = extract.read_connectors(CATALOG_PY)
    html = read_page("docs/connectors/index.html")
    for preset in presets:
        assert f'id="preset-{preset["id"]}"' in html, f"{preset['id']} is missing from the docs"
        assert f"POST /api/connectors/{preset['id']}/health" in html


def test_every_tool_signature_has_a_copy_control():
    # The MCP reference is the page readers copy signatures from. Each tool's
    # code block must carry its own control, not one shared button that copies
    # whichever block happens to be first.
    tools = extract.read_tools(MCP_SERVER_PY, CONTRACT_PY)
    html = read_page("docs/mcp/index.html")
    for tool in tools:
        section = html.split(f'id="tool-{tool["name"]}"', 1)[1].split("</section>", 1)[0]
        assert 'class="copy-btn"' in section, f"{tool['name']} has no copy control"
        assert "data-copy" in section, f"{tool['name']} copy control is not wired"


def test_the_schema_block_has_a_copy_control():
    html = read_page("docs/odi-schema/index.html")
    section = html.split('id="odi-schema"', 1)[1].split("</section>", 1)[0]
    assert 'class="copy-btn"' in section
    assert "data-copy" in section


def test_the_copy_control_reports_that_it_copied():
    # The acceptance is a visible Copied state, not just a button. The script
    # is static, so this is the closest the site's test suite can get to the
    # click without a browser.
    script = (SITE / "assets" / "main.js").read_text(encoding="utf-8")
    assert 'document.querySelectorAll("[data-copy]")' in script
    assert 'button.textContent = "Copied"' in script


# ------------------------------------------------------------ the sample workspace

SAMPLE_FIXTURE = SITE / "content" / "sample-study.json"
SAMPLE_OUTPUT = SITE / "sample" / "index.html"
EXTERNAL_REFERENCE = re.compile(r"https?://", re.IGNORECASE)


def _sample_fixture() -> dict:
    return json.loads(SAMPLE_FIXTURE.read_text(encoding="utf-8"))


def test_the_landing_primary_cta_points_at_the_committed_sample():
    # The primary call to action is the sample, not an adjectives-based claim.
    # It points at the committed page, so the site keeps working when the API
    # is down.
    landing = read_page("index.html")
    hero = landing.split('class="hero__actions"', 1)[1].split("</div>", 1)[0]
    assert 'href="sample/"' in hero
    assert SAMPLE_OUTPUT.is_file()
    # "resolves to" means the href lands on the committed page: the page the
    # build serves at that href is the committed file, byte for byte.
    assert read_page("sample/index.html") == SAMPLE_OUTPUT.read_text(encoding="utf-8")


def test_the_sample_page_is_served_by_the_site_build():
    html = read_page("sample/index.html")
    assert "<h1" in html
    assert "sample" in html.lower()


def test_the_committed_sample_matches_a_fresh_render():
    # The drift alarm: the committed page is regenerated from the fixture and
    # compared byte for byte, so it cannot disagree with the fixture.
    assert SAMPLE_OUTPUT.read_text(encoding="utf-8") == build_sample.render()


def test_the_committed_sample_has_no_external_reference():
    # The no-network rule is a grep over the committed file: there is no server
    # in the path to test, so the assertion is on the artifact itself.
    html = SAMPLE_OUTPUT.read_text(encoding="utf-8")
    assert not EXTERNAL_REFERENCE.search(html)
    for tag in re.findall(r"<(?:script|link|img|iframe)\b[^>]*>", html, re.IGNORECASE):
        assert "http" not in tag.lower(), tag


def test_the_sample_page_states_its_generation_date():
    fixture = _sample_fixture()
    html = read_page("sample/index.html")
    assert fixture["generated"] in html
    assert "<time" in html


def test_every_sample_row_carries_the_sample_marker():
    fixture = _sample_fixture()
    rows = 1 + len(fixture["steps"]) + len(fixture["outcomes"]) + len(fixture["evidence"])
    html = read_page("sample/index.html")
    assert html.count('class="marker"') == rows


def test_the_sample_page_uses_a_reading_column():
    """Header, main and footer share one centered column with a readable measure."""
    template = (SITE / "templates" / "sample.html").read_text(encoding="utf-8")
    html = read_page("sample/index.html")
    for source in (template, html):
        assert "header.banner, main, footer" in source
        assert "max-width: 1040px" in source
        assert "font-size: 0.78rem" in source
        assert "overflow-wrap: anywhere" in source
        assert "footer a { display: inline-flex" in source
        assert "min-height: 44px" in source
        assert "a:focus-visible" in source
        assert 'class="outcomes"' in source


def test_every_outcome_cell_is_labelled_for_small_screens():
    fixture = _sample_fixture()
    html = read_page("sample/index.html")
    section = html.split("<h2>Outcomes, ranked by opportunity</h2>", 1)[1].split("</table>", 1)[0]
    for label in ("Id", "Outcome", "Importance", "Satisfaction", "Opportunity", "Origin"):
        assert section.count(f'data-label="{label}"') == len(fixture["outcomes"]), label


def test_the_sample_page_stacks_the_outcomes_table_on_small_screens():
    template = (SITE / "templates" / "sample.html").read_text(encoding="utf-8")
    assert "@media (max-width: 640px)" in template
    assert "table.outcomes tr" in template
    assert "table.outcomes td::before" in template
    assert 'content: attr(data-label) ": "' in template


def test_the_sample_build_refuses_an_invented_numeral():
    # The application's own rule, applied to the build: every numeral on the
    # page must exist in the fixture. The check is exercised directly, so a
    # numeral the template hardcodes rather than reads is a build failure.
    fixture = _sample_fixture()
    page = build_sample.render()
    assert build_sample.invented_numbers(page, fixture) == []
    assert build_sample.invented_numbers(page + " 4242", fixture) == ["4242"]


def test_sample_outcomes_stay_about_invoice_reconciliation():
    forbidden = ("payment", "refund", "churn")
    offenders = [
        outcome["id"]
        for outcome in _sample_fixture()["outcomes"]
        if any(word in outcome["statement"].lower() for word in forbidden)
    ]
    assert not offenders, f"outcomes mention unrelated work: {offenders}"


def test_every_outcome_is_supported_by_named_evidence():
    fixture = _sample_fixture()
    outcome_ids = {outcome["id"] for outcome in fixture["outcomes"]}
    evidence = fixture["evidence"]
    assert evidence, "the sample needs at least one evidence row"
    for outcome in fixture["outcomes"]:
        assert any(item["outcome_id"] == outcome["id"] for item in evidence), (
            f"{outcome['id']} has no evidence row"
        )
    for item in evidence:
        assert item["outcome_id"] in outcome_ids, item
        assert item["source"].strip(), item
        assert " — " in item["source"], item


def test_sample_opportunity_scores_match_the_formula():
    for outcome in _sample_fixture()["outcomes"]:
        expected = outcome["importance"] + (outcome["importance"] - outcome["satisfaction"])
        assert outcome["opportunity"] == pytest.approx(expected), outcome["id"]


def test_the_sample_copy_has_no_demo_workspace_instruction():
    paths = (
        SAMPLE_FIXTURE,
        SITE / "templates" / "sample.html",
        SAMPLE_OUTPUT,
    )
    for path in paths:
        text = path.read_text(encoding="utf-8").lower()
        assert "demo workspace" not in text, path
        assert "load a demo" not in text, path


def _footer_links(path: Path) -> list[str]:
    html = path.read_text(encoding="utf-8")
    footer = html.split("<footer>", 1)[1].split("</footer>", 1)[0]
    return re.findall(r'<a\s+[^>]*href="([^"]+)"', footer)


def test_the_sample_footer_links_only_to_existing_pages(tmp_path):
    built = tmp_path / "site"
    build_site.build(built)
    for path in (SITE / "templates" / "sample.html", SAMPLE_OUTPUT):
        hrefs = _footer_links(path)
        assert hrefs, f"{path} has no footer links"
        assert hrefs == ["../docs/", "../"], hrefs
        for href in hrefs:
            assert not href.startswith(("http://", "https://", "//", "#")), href
            assert not href.startswith("/"), href
            target = (built / "sample" / href).resolve()
            assert target.exists(), f"{href} does not resolve under the built site"


def test_the_evidence_table_shows_each_outcome():
    fixture = _sample_fixture()
    html = read_page("sample/index.html")
    section = html.split("<h2>Evidence</h2>", 1)[1].split("</table>", 1)[0]
    assert '<th scope="col">Outcome</th>' in section
    for item in fixture["evidence"]:
        assert f"<td>{item['outcome_id']}</td>" in section
