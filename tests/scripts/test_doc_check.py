"""Unit tests for scripts/doc_check.py (issue #97)."""

from __future__ import annotations

from pathlib import Path

from doc_check import (
    ALL_METHODS,
    collect_issues,
    documented_cli_commands,
    documented_env_vars,
    documented_file_paths,
    missing_cli_commands,
    missing_env_vars,
    missing_file_paths,
    missing_routes,
    readme_code_overview_paths,
    worker_routes,
)


def test_extracts_documented_cli_commands_without_their_arguments() -> None:
    text = (
        "```bash\n"
        "odi jobs list --limit 5\n"
        "odi score 8 2\n"
        "agentic-odi connectors health\n"
        "uv run python -m agentic_odi_cli signals unread\n"
        "```\n"
    )

    assert documented_cli_commands(text) == [
        ("jobs", "list"),
        ("score",),
        ("connectors", "health"),
        ("signals", "unread"),
    ]


def test_ignores_commands_that_do_not_start_with_a_known_entry_point() -> None:
    text = (
        "```bash\n"
        "npm --prefix apps/studio run dev\n"
        "curl -fsSL https://example.com/install.sh | sh\n"
        "uv run python scripts/dev.py\n"
        "```\n"
    )

    assert documented_cli_commands(text) == []


def test_reports_a_documented_command_that_does_not_exist() -> None:
    tree = {("jobs", "list"), ("score",)}

    assert missing_cli_commands("```bash\nodi jobs inspect\n```", tree) == ["odi jobs inspect"]


def test_accepts_a_leaf_command_followed_by_positional_arguments() -> None:
    tree = {("score",)}

    assert missing_cli_commands("```bash\nodi score 8 2\n```", tree) == []


def test_reports_a_documented_path_that_does_not_exist(tmp_path: Path) -> None:
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs" / "real.md").write_text("x", encoding="utf-8")

    missing = missing_file_paths({"guide": "See `docs/real.md` and `docs/gone.md`."}, root=tmp_path)

    assert missing == ["docs/gone.md"]


def test_accepts_a_line_range_suffix_on_a_real_path(tmp_path: Path) -> None:
    target = tmp_path / "packages" / "core"
    target.mkdir(parents=True)
    (target / "models.py").write_text("x", encoding="utf-8")

    missing = missing_file_paths({"guide": "See `packages/core/models.py:116-121`."}, root=tmp_path)

    assert missing == []


def test_ignores_code_spans_that_do_not_look_like_repo_paths() -> None:
    text = "`packages/**/*.py`, `https://example.com/apps/x`, `the/answer`, `GET /api/jobs`"

    assert documented_file_paths(text) == []


def test_accepts_a_directory_path(tmp_path: Path) -> None:
    (tmp_path / "apps" / "cli").mkdir(parents=True)

    assert missing_file_paths({"guide": "`apps/cli/`"}, root=tmp_path) == []


def test_matches_routes_through_their_path_parameters() -> None:
    routes = {("POST", "/api/signals/{signal_id}/read")}
    text = "`POST /api/signals/{id}/read`"

    assert missing_routes({"notifications": text}, routes) == []


def test_reports_a_documented_route_the_router_does_not_serve() -> None:
    routes = {("GET", "/api/signals")}

    missing = missing_routes({"guide": "`GET /api/imagination`"}, routes)

    assert missing == ["GET /api/imagination"]


def _worker_source(tmp_path: Path) -> Path:
    worker = tmp_path / "infra" / "cloudflare" / "worker.ts"
    worker.parent.mkdir(parents=True)
    worker.write_text(
        'if (url.pathname === "/api/build") {\n'
        '  if (request.method !== "GET") {\n'
        "    return 405;\n"
        "  }\n"
        "  return 200;\n"
        "}\n"
        "const sidecar = env.SIDECAR_URL;\n"
        'if (url.pathname === "/api/capabilities") {\n'
        "  return 200;\n"
        "}\n",
        encoding="utf-8",
    )
    return worker


def test_a_route_the_worker_answers_is_read_from_its_source(tmp_path: Path) -> None:
    # The Worker has no router object to introspect, so `docs/deployment.md`
    # could not name `/api/build` if the check only knew the sidecar's routes.
    _worker_source(tmp_path)

    assert worker_routes(root=tmp_path) == {"/api/build": {"GET"}, "/api/capabilities": ALL_METHODS}


def test_a_method_the_worker_refuses_is_still_reported_as_missing(tmp_path: Path) -> None:
    _worker_source(tmp_path)

    missing = missing_routes(
        {"guide": "`GET /api/build`\n`POST /api/build`"},
        set(),
        worker_routes(root=tmp_path),
    )

    assert missing == ["POST /api/build"]


def test_a_bare_worker_route_path_counts_as_served(tmp_path: Path) -> None:
    _worker_source(tmp_path)

    assert missing_routes({"guide": "`/api/build`"}, set(), worker_routes(root=tmp_path)) == []


def test_reports_an_environment_variable_nothing_reads() -> None:
    sources = "DB = os.environ.get('AGENTIC_ODI_DB')"

    missing = missing_env_vars(
        {"guide": "Set `AGENTIC_ODI_DB` and `AGENTIC_ODI_IMAGINARY`."}, sources
    )

    assert missing == ["AGENTIC_ODI_IMAGINARY"]


def test_readme_code_overview_paths_come_from_the_table(tmp_path: Path) -> None:
    readme = (
        "## Code Overview\n\n"
        "| Path | Distribution | Description |\n"
        "|---|---|---|\n"
        "| **`packages/core/`** | `agentic-odi-core` | Domain models. |\n"
        "| `scripts/` | — | Tooling. |\n"
        "\n## Next\n"
    )

    assert readme_code_overview_paths(readme) == ["packages/core/", "scripts/"]


def test_the_repository_documentation_matches_the_code() -> None:
    assert collect_issues() == []


def test_env_vars_are_not_invented_by_the_checker() -> None:
    assert documented_env_vars("`AGENTIC_ODI_DB` then `AGENTIC_ODI_DB`") == {"AGENTIC_ODI_DB"}


def test_tier_bar_wording_agrees_across_the_docs() -> None:
    # --changed opens the PR and --default gates merge review
    # (.agents/workflows/test.md); every doc that names the tiers must attach
    # each timing to the matching flag rather than drifting between them.
    import re

    root = Path(__file__).resolve().parents[2]
    test_md = (root / ".agents/workflows/test.md").read_text(encoding="utf-8")
    template = (root / ".github/pull_request_template.md").read_text(encoding="utf-8")
    agents = (root / "AGENTS.md").read_text(encoding="utf-8")
    instructions = (root / ".agents/rules/agent_instructions.md").read_text(encoding="utf-8")
    readme = (root / "README.md").read_text(encoding="utf-8")
    development = (root / "docs/development.md").read_text(encoding="utf-8")
    testing = (root / "docs/architecture/testing.md").read_text(encoding="utf-8")

    # .agents/workflows/test.md table rows and merge-review heading
    assert re.search(
        r"^\|\s*`--changed`[^|\n]*\|[^|\n]*\|[^|\n]*Bar for opening a PR", test_md, re.M
    )
    assert re.search(
        r"^\|\s*`--default`[^|\n]*\|[^|\n]*\|[^|\n]*Before asking for merge review",
        test_md,
        re.M,
    )
    assert "### Default tier — the bar for merge review" in test_md

    # .github/pull_request_template.md
    assert "fast (`--changed`, the bar for opening a PR)" in template
    assert "default (before merge review)" in template

    # AGENTS.md (both the pre-PR rule and the Pillar 5 delivery note)
    assert re.search(r"Before opening a PR.*verify\.py --changed", agents)
    assert re.search(r"Before asking for merge review, run `--default`", agents)
    assert re.search(
        r"Before opening a pull request, run the `--changed` tier.*run `--default` before asking for merge review",
        agents,
    )

    # .agents/rules/agent_instructions.md (both bullets under Testing Strategy)
    assert re.search(
        r"before opening a pull request,\s*run the `--changed`\s*\(fast\) tier.*run `--default`\s*before asking for merge review",
        instructions,
        re.DOTALL,
    )
    assert re.search(
        r"verify\.py --changed` as the bar for opening a PR;\s*`--default` before asking for merge review",
        instructions,
    )

    # README.md
    assert re.search(
        r"Open a pull request against the `--changed` \(fast\) tier.*run `--default` before asking for merge review",
        readme,
        re.DOTALL,
    )
    assert "verify.py --changed  # PR bar" in readme

    # docs/development.md
    assert re.search(
        r"Before opening a PR\*\*.*verify\.py --changed.*PR bar", development, re.DOTALL
    )
    assert re.search(r"verify\.py --default\s*#\s*merge-review bar", development)
    assert re.search(
        r"pre-PR procedure.*`--changed` \(fast\)\s*tier.*run\s*`--default`.*before asking for merge review",
        development,
        re.DOTALL,
    )

    # docs/architecture/testing.md
    assert re.search(r"^-\s*`--changed`\s*—\s*PR bar\.", testing, re.M)
    assert re.search(r"^-\s*`--default`\s*—\s*merge-review bar\.", testing, re.M)
