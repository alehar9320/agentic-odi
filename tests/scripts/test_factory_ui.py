"""Tests for the static factory Next 3 Actions HTML queue UI."""

from __future__ import annotations

import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import factory_queue  # noqa: E402


def test_factory_html_has_noindex_and_zero_external_requests() -> None:
    html_path = ROOT / "factory" / "index.html"
    assert html_path.is_file()
    text = html_path.read_text(encoding="utf-8")

    assert '<meta name="robots" content="noindex, nofollow"' in text
    assert '<script src="http' not in text
    assert '<link href="http' not in text
    assert "@import url(" not in text
    assert "apps/studio" not in text
    assert "./factory-queue.json" in text
    assert "unreported" in text


def test_pages_workflow_builds_factory_without_rsync() -> None:
    pages_yml = (ROOT / ".github" / "workflows" / "pages.yml").read_text(encoding="utf-8")
    assert "schedule:" in pages_yml
    assert "pull-requests: read" in pages_yml
    assert "factory/index.html" in pages_yml
    assert "factory_queue.py" in pages_yml
    assert "rsync" not in pages_yml


def test_factory_queue_cli_writes_json_file(tmp_path: Path) -> None:
    out_file = tmp_path / "q.json"
    rc = factory_queue.main(["--out", str(out_file)])
    assert rc == 0
    payload = json.loads(out_file.read_text(encoding="utf-8"))
    assert payload["schema_version"] == "factory-queue-v1"
    for key in ("top_3", "more", "buckets", "velocity"):
        assert key in payload
