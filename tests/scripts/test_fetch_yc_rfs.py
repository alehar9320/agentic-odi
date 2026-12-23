import ast
import json
from pathlib import Path

from scripts import fetch_yc_rfs as rfs

FIXTURE = Path(__file__).parent / "fixtures" / "yc-rfs.html"


def test_parses_batch_and_entries():
    snapshot = rfs.build_snapshot(FIXTURE.read_text(), fetched_at="2026-12-19T00:00:00+00:00")

    assert snapshot["batch"] == "Winter 2027"
    assert snapshot["source_url"] == rfs.RFS_URL
    assert snapshot["fetched_at"] == "2026-12-19T00:00:00+00:00"
    assert [item["slug"] for item in snapshot["items"]] == [
        "own-your-intelligence",
        "the-15-an-hour-expert",
    ]
    expert = snapshot["items"][1]
    assert expert["title"] == "The $15-an-Hour Expert"
    assert expert["author"] == "Brad Flora"
    assert expert["description"].startswith("AI that turns an ordinary worker")


def test_check_accepts_committed_snapshot():
    snapshot = json.loads(rfs.DEFAULT_OUT.read_text())

    assert rfs.validate(snapshot) == []
    assert snapshot["batch"] == "Winter 2027"
    slugs = {item["slug"] for item in snapshot["items"]}
    assert {
        "the-15-an-hour-expert",
        "plaid-for-government-benefits",
        "ai-for-city-hall",
        "llms-that-write-well",
        "ai-for-the-air-gapped-economy",
        "own-your-intelligence",
    } <= slugs


def test_validate_reports_missing_and_unsorted_items():
    errors = rfs.validate(
        {
            "source_url": "x",
            "batch": "Winter 2027",
            "fetched_at": "now",
            "items": [
                {"slug": "b", "title": "B", "author": "A", "description": "D"},
                {"slug": "a", "title": "", "author": "A", "description": "D"},
            ],
        }
    )

    assert "items[1].title must be a non-empty string" in errors
    assert "items must be sorted by slug" in errors


def test_from_file_writes_valid_snapshot(tmp_path):
    out = tmp_path / "snapshot.json"

    assert rfs.main(["--from-file", str(FIXTURE), "--out", str(out)]) == 0
    assert rfs.main(["--check", "--out", str(out)]) == 0
    assert json.loads(out.read_text())["batch"] == "Winter 2027"


def test_check_rejects_missing_file(tmp_path, capsys):
    assert rfs.main(["--check", "--out", str(tmp_path / "missing.json")]) == 1
    assert "missing.json" in capsys.readouterr().err


def test_script_imports_only_stdlib():
    tree = ast.parse(Path(rfs.__file__).read_text())
    modules = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            modules.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom) and node.module:
            modules.add(node.module.split(".")[0])

    assert modules <= {
        "__future__",
        "argparse",
        "datetime",
        "html",
        "json",
        "pathlib",
        "re",
        "sys",
        "urllib",
    }
