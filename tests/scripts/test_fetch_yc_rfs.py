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


def test_the_script_imports_only_the_standard_library() -> None:
    tree = ast.parse(SCRIPT.read_text(encoding="utf-8"))
    roots: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            roots.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.level == 0 and node.module:
            roots.add(node.module.split(".")[0])

    assert roots <= set(sys.stdlib_module_names) | {"__future__"}
