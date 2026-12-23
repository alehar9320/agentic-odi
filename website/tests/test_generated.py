"""The build must be deterministic, and generated output must never be tracked."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import build_site
import extract
import jinja2
import pytest
from site_support import ROOT


def _tree(root):
    return {
        path.relative_to(root).as_posix(): path.read_bytes()
        for path in sorted(root.rglob("*"))
        if path.is_file()
    }


def test_build_is_deterministic(tmp_path):
    first = tmp_path / "a"
    second = tmp_path / "b"
    build_site.build(first)
    build_site.build(second)
    assert _tree(first) == _tree(second)


def test_build_emits_expected_pages(tmp_path):
    build_site.build(tmp_path)
    for rel in ("index.html", "404.html", "sitemap.xml", "robots.txt"):
        assert (tmp_path / rel).is_file()


def test_check_fails_when_output_is_stale(tmp_path):
    build_site.build(tmp_path)
    (tmp_path / "index.html").write_text("stale", encoding="utf-8")
    with pytest.raises(SystemExit):
        build_site.build(tmp_path, check=True)


def test_check_passes_when_output_is_current(tmp_path):
    build_site.build(tmp_path)
    build_site.build(tmp_path, check=True)


def test_broken_reference_fails_the_build():
    # A page that points at an asset the build never wrote is broken even
    # though it renders; the build must name the page and the reference.
    files = build_site._render_site()
    files["index.html"] = files["index.html"].replace(
        b"</head>",
        b'<link rel="stylesheet" href="assets/missing.css"></head>',
        1,
    )
    violations = build_site._reference_violations(files)
    assert violations == [
        "index.html references 'assets/missing.css', which is not in the build output"
    ]


def test_an_unrendered_template_slot_fails_the_build():
    # A blank section is a page that shipped with a slot the build never
    # filled; the environment must refuse to render it silently.
    env = build_site.environment()
    with pytest.raises(jinja2.UndefinedError):
        env.from_string("<h1>{{ missing_slot }}</h1>").render()


def test_every_local_reference_resolves():
    # The current tree must pass the same check the build enforces.
    files = build_site._render_site()
    assert build_site._broken_references(files) == []


def test_a_committed_page_that_drifts_fails_the_check(tmp_path):
    site = tmp_path / "site"
    site.mkdir()
    page = site / build_site.SAMPLE_OUTPUT
    page.parent.mkdir(parents=True, exist_ok=True)
    page.write_text("stale", encoding="utf-8")
    with pytest.raises(SystemExit):
        build_site.check_committed(site)


def test_committed_outputs_are_current():
    # The committed sample page must match a fresh build of the fixture.
    build_site.check_committed()


def test_generated_output_is_not_tracked():
    # ``website/dist/`` is generated; it must never reappear in source control.
    result = subprocess.run(
        ["git", "ls-files", "--", "website/dist"],
        cwd=ROOT,
        text=True,
        capture_output=True,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == "", (
        "website/dist is generated; build it instead of committing it"
    )


def test_the_cli_reference_mentions_every_registered_command():
    # The CLI reference is hand-written, so this is the only thing keeping it
    # from falling behind the commands the CLI actually registers.
    commands = extract.read_cli(ROOT / "apps" / "cli" / "src" / "agentic_odi_cli" / "cli.py")
    reference = (ROOT / "docs" / "cli.md").read_text(encoding="utf-8")

    assert commands
    missing = [command["name"] for command in commands if command["name"] not in reference]
    assert missing == []


def test_read_cli_matches_the_live_typer_tree():
    # The extractor is the oracle for the reference test above, so it must be
    # pinned against the live Typer tree itself - an AST guess that misses
    # whole command groups would pass both tests vacuously.
    from agentic_odi_cli.cli import app
    from typer.main import get_command

    live = get_command(app)
    extracted = extract.read_cli(ROOT / "apps" / "cli" / "src" / "agentic_odi_cli" / "cli.py")

    assert [c["name"] for c in extracted] == sorted(live.commands)
    by_name = {c["name"]: c for c in extracted}
    for name, command in live.commands.items():
        live_subs = sorted(getattr(command, "commands", {}) or {})
        assert [s["name"] for s in by_name[name]["subcommands"]] == live_subs


def test_build_emits_a_search_index(tmp_path):
    # The docs are static, so the only way to search them without a network
    # call is an index the build writes next to the pages.
    build_site.build(tmp_path)
    entries = json.loads((tmp_path / "search-index.json").read_text(encoding="utf-8"))
    assert entries
    for entry in entries:
        assert entry["title"]
        assert isinstance(entry["url"], str)
        assert not entry["url"].startswith("http")
        assert "excerpt" in entry


def test_build_refuses_nonempty_unmarked_out_dir(tmp_path):
    out = tmp_path / "site-out"
    (out / "sub").mkdir(parents=True)
    sentinel = out / "sub" / "important.txt"
    sentinel.write_text("IMPORTANT\n", encoding="utf-8")

    with pytest.raises(ValueError, match="refusing"):
        build_site.build(out)

    assert sentinel.read_text(encoding="utf-8") == "IMPORTANT\n"


def test_build_refuses_protected_out_dirs(tmp_path, monkeypatch):
    monkeypatch.setattr(build_site, "_render_site", lambda: {"index.html": b"<!doctype html>"})

    for protected in (
        Path("/"),
        Path.home(),
        build_site.ROOT,
        build_site.ROOT.parent,
        build_site.SITE,
        build_site.SITE / "templates",
    ):
        with pytest.raises(ValueError, match="refusing"):
            build_site.build(protected)

    sub = tmp_path / "sub"
    sub.mkdir()
    monkeypatch.chdir(sub)
    with pytest.raises(ValueError, match="refusing"):
        build_site.build(sub)
    with pytest.raises(ValueError, match="refusing"):
        build_site.build(tmp_path)

    not_a_dir = tmp_path / "file.txt"
    not_a_dir.write_text("keep\n", encoding="utf-8")
    with pytest.raises(ValueError, match="not a directory"):
        build_site.build(not_a_dir)
    assert not_a_dir.read_text(encoding="utf-8") == "keep\n"


def test_build_allows_empty_and_marked_rebuilds(tmp_path, monkeypatch):
    monkeypatch.setattr(build_site, "_render_site", lambda: {"index.html": b"<!doctype html>"})

    empty_out = tmp_path / "empty-out"
    empty_out.mkdir()
    build_site.build(empty_out)
    assert (empty_out / build_site.BUILD_MARKER).is_file()

    # Rebuilding over a marked directory succeeds, removes stale files, and passes --check.
    stale = empty_out / "stale.html"
    stale.write_text("stale", encoding="utf-8")
    build_site.build(empty_out)
    assert not stale.exists()
    assert (empty_out / build_site.BUILD_MARKER).is_file()
    build_site.build(empty_out, check=True)


@pytest.mark.parametrize(
    "bad_name",
    [
        "docs/../../../pwned/index.html",
        "/etc/passwd",
        r"docs\..\..\pwned\index.html",
        r"C:\pwned\index.html",
        "C:pwned/index.html",
        "",
        ".",
        "docs//index.html",
    ],
)
def test_build_refuses_rendered_name_escaping_out_dir(tmp_path, monkeypatch, bad_name):
    out = tmp_path / "out"
    monkeypatch.setattr(
        build_site,
        "_render_site",
        lambda: {bad_name: b"PWNED"},
    )

    with pytest.raises(ValueError, match="escapes|outside"):
        build_site.build(out)

    assert not (tmp_path / "pwned" / "index.html").exists()


def test_build_refuses_symlink_escape_in_or_at_out_dir(tmp_path, monkeypatch):
    outside = tmp_path / "outside"
    outside.mkdir()

    out_with_inner_link = tmp_path / "out_inner"
    out_with_inner_link.mkdir()
    (out_with_inner_link / "docs").symlink_to(outside)

    monkeypatch.setattr(
        build_site,
        "_render_site",
        lambda: {"docs/pwned/index.html": b"PWNED"},
    )
    with pytest.raises(ValueError, match="escapes|outside"):
        build_site.build(out_with_inner_link)
    assert not (outside / "pwned" / "index.html").exists()

    out_symlink = tmp_path / "out_link"
    out_symlink.symlink_to(outside)
    with pytest.raises(ValueError, match="symlink"):
        build_site.build(out_symlink)
    assert not (outside / "docs" / "pwned" / "index.html").exists()


def test_the_search_index_covers_every_page(tmp_path):
    build_site.build(tmp_path)
    entries = json.loads((tmp_path / "search-index.json").read_text(encoding="utf-8"))
    pages = {
        path.relative_to(tmp_path).as_posix()
        for path in tmp_path.rglob("*.html")
        if path.name != "404.html"
    }
    expected = {"" if page == "index.html" else page[: -len("index.html")] for page in pages}
    assert {entry["url"] for entry in entries} == expected
