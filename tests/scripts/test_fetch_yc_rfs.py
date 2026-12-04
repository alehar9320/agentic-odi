"""The RFS snapshot fetcher parses the page, writes a validated snapshot, and
stays stdlib-only."""

from __future__ import annotations

import ast
import json
import sys
from pathlib import Path

import fetch_yc_rfs
import pytest

FIXTURE = Path(__file__).parent / "fixtures" / "yc_rfs_sample.html"
SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "fetch_yc_rfs.py"
COMMITTED = (
    Path(__file__).resolve().parents[2]
    / "apps"
    / "studio"
    / "src"
    / "data"
    / "yc-rfs.snapshot.json"
)


def test_parses_batch_titles_authors_and_descriptions() -> None:
    batch, items = fetch_yc_rfs.parse_page(FIXTURE.read_text(encoding="utf-8"))

    assert batch == "Winter 2027"
    assert [item["slug"] for item in items] == ["alpha-entry", "beta-entry"]

    alpha = items[0]
    assert alpha["title"] == "Alpha Entry"
    assert alpha["author"] == "Ada Lovelace"
    # The archive prefix is stripped so the snapshot names the live source.
    assert alpha["author_url"] == "https://www.ycombinator.com/people/ada-lovelace"
    assert "First paragraph of alpha.\n\nSecond paragraph" in alpha["description"]
    assert "emphasis" in alpha["description"]

    assert items[1]["author"] == "Grace Hopper"


def test_an_id_alone_is_not_an_entry() -> None:
    _, items = fetch_yc_rfs.parse_page(FIXTURE.read_text(encoding="utf-8"))

    assert "toc-container" not in {item["slug"] for item in items}


def test_from_file_writes_a_valid_snapshot(tmp_path: Path) -> None:
    out = tmp_path / "snapshot.json"

    assert fetch_yc_rfs.main(["--from-file", str(FIXTURE), "--out", str(out)]) == 0

    data = json.loads(out.read_text(encoding="utf-8"))
    assert fetch_yc_rfs.validate_snapshot(data) == []
    assert data["batch"] == "Winter 2027"
    assert data["source_url"] == fetch_yc_rfs.SOURCE_URL
    assert [item["slug"] for item in data["items"]] == ["alpha-entry", "beta-entry"]


def test_check_accepts_a_written_snapshot_and_rejects_a_broken_one(tmp_path: Path) -> None:
    out = tmp_path / "snapshot.json"
    fetch_yc_rfs.main(["--from-file", str(FIXTURE), "--out", str(out)])

    assert fetch_yc_rfs.main(["--check", "--out", str(out)]) == 0

    out.write_text(json.dumps({"batch": "Winter 2027", "items": []}), encoding="utf-8")
    assert fetch_yc_rfs.main(["--check", "--out", str(out)]) == 1


def test_a_page_without_entries_is_refused() -> None:
    with pytest.raises(ValueError):
        fetch_yc_rfs.build_snapshot("<html><body><h1>Nothing here</h1></body></html>")


def test_the_committed_snapshot_is_valid() -> None:
    data = json.loads(COMMITTED.read_text(encoding="utf-8"))

    assert fetch_yc_rfs.validate_snapshot(data) == []
    assert data["batch"] == "Winter 2027"
    assert len(data["items"]) >= 6


def _two_entry_page(alpha_description: str, alpha_byline: str | None = None) -> str:
    """A page shaped like the live RFS markup, narrowed to two entries."""
    byline = alpha_byline or ('<a href="https://www.ycombinator.com/people/ada">Ada</a>')
    return f"""<html><body>
<h2 class="mb-3 font-['Source_Serif_4',serif]">Winter 2027</h2>
<div id="alpha-entry"><div class="border-t py-10">
<h3>Alpha Entry</h3><span>By {byline}</span>
<div class="whitespace-pre-wrap">{alpha_description}</div></div></div>
<div id="beta-entry"><div class="border-t py-10">
<h3>Beta Entry</h3>
<span>By <a href="https://www.ycombinator.com/people/grace">Grace</a></span>
<div class="whitespace-pre-wrap">Beta description.</div></div></div>
</body></html>"""


def test_a_void_element_does_not_shift_entry_depth() -> None:
    # A <br> has no end tag; counting it as open corrupted every later depth,
    # which dropped the next entry and gave the first one the wrong author.
    _, items = fetch_yc_rfs.parse_page(_two_entry_page("Line one<br>Line two"))

    assert [item["slug"] for item in items] == ["alpha-entry", "beta-entry"]
    assert items[0]["author"] == "Ada"
    assert items[0]["description"] == "Line one Line two"
    assert items[1]["author"] == "Grace"
    assert items[1]["description"] == "Beta description."


def test_a_people_link_inside_the_description_is_not_the_byline() -> None:
    _, items = fetch_yc_rfs.parse_page(
        _two_entry_page(
            'See <a href="https://www.ycombinator.com/people/someone">a founder</a> for context.'
        )
    )

    assert items[0]["author"] == "Ada"
    assert items[0]["author_url"] == "https://www.ycombinator.com/people/ada"
    assert items[0]["description"] == "See a founder for context."


def test_an_invalid_parse_never_overwrites_the_snapshot(tmp_path: Path) -> None:
    out = tmp_path / "snapshot.json"
    out.write_text('{"sentinel": true}\n', encoding="utf-8")
    missing_author = tmp_path / "page.html"
    missing_author.write_text(
        _two_entry_page("Alpha text.", alpha_byline="Anonymous"), encoding="utf-8"
    )

    assert fetch_yc_rfs.main(["--from-file", str(missing_author), "--out", str(out)]) == 1
    assert out.read_text(encoding="utf-8") == '{"sentinel": true}\n'


def test_the_script_imports_only_the_standard_library() -> None:
    tree = ast.parse(SCRIPT.read_text(encoding="utf-8"))
    roots: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            roots.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            roots.add(node.module.split(".")[0])

    assert roots <= set(sys.stdlib_module_names) | {"__future__"}
