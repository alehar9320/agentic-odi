"""Studio fallback previews run on GitHub Actions and Netlify, not Cloudflare.

When Cloudflare is unavailable (spent Workers Builds minutes, spent daily Worker
requests, or missing credentials), a topic branch should still be previewable.
`.github/workflows/preview-studio.yml` builds the static Studio SPA on GitHub
Actions and uploads it to Netlify as a draft preview, which costs no Cloudflare
build minutes or Worker requests and no Netlify credits. These tests pin that
wiring and the manual setup the guide documents.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "preview-studio.yml"
GUIDE = ROOT / "docs" / "deployment.md"
LIVING = ROOT / "docs" / "living-studio.md"
TEMPLATE = ROOT / ".github" / "pull_request_template.md"

STUDIO_INPUTS = [
    "apps/studio/**",
    ".github/workflows/preview-studio.yml",
]


def _raw() -> str:
    assert WORKFLOW.is_file(), "missing .github/workflows/preview-studio.yml"
    return WORKFLOW.read_text(encoding="utf-8")


def _config() -> dict:
    return yaml.safe_load(_raw())


def _triggers() -> dict:
    # PyYAML reads the YAML 1.1 key `on:` as boolean True; GitHub reads it as `on`.
    config = _config()
    return config.get("on", config.get(True))


def _job(name: str = "preview") -> dict:
    return _config()["jobs"][name]


def _step_text(job: dict) -> str:
    return "\n".join(
        value
        for step in job["steps"]
        for value in (step.get("run", ""), *(step.get("env") or {}).values())
    )


def test_topic_branch_pushes_open_pull_requests_and_dispatch_start_previews() -> None:
    triggers = _triggers()
    assert triggers["push"]["branches-ignore"] == ["main"]
    assert triggers["pull_request"]["branches"] == ["main"]
    assert triggers["pull_request"]["types"] == ["opened", "reopened"]
    assert "workflow_dispatch" in triggers


def test_previews_only_start_when_studio_inputs_change() -> None:
    triggers = _triggers()
    assert triggers["push"]["paths"] == STUDIO_INPUTS
    assert triggers["pull_request"]["paths"] == STUDIO_INPUTS


def test_deleted_branches_and_fork_pull_requests_do_not_deploy() -> None:
    job = _job()
    assert "github.event.deleted != true" in job["if"]
    assert "github.event.pull_request.head.repo.full_name == github.repository" in job["if"]
    assert job["permissions"]["contents"] == "read"
    assert job["permissions"]["pull-requests"] == "write"


def test_netlify_cli_is_pinned_and_deploys_the_prebuilt_static_output() -> None:
    config = _config()
    assert re.fullmatch(r"\d+\.\d+\.\d+", config["env"]["NETLIFY_CLI_VERSION"])
    raw = _raw()
    assert 'npx --yes "netlify-cli@${NETLIFY_CLI_VERSION}" deploy' in raw
    assert "--no-build" in raw
    assert "--dir apps/studio/dist" in raw
    assert '--alias "$alias_name"' in raw
    assert "--json" in raw
    assert re.search(r"--prod\b", raw) is None


def test_build_runs_in_actions_and_netlify_gets_spa_and_api_rules() -> None:
    text = _step_text(_job())
    assert "npm --prefix apps/studio ci" in text
    assert "npm --prefix apps/studio run build" in text
    assert "STUDIO_BUILD_COMMIT: ${{ github.event.pull_request.head.sha || github.sha }}" in _raw()
    assert "apps/studio/dist/_redirects" in text
    assert "/api/*  /index.html  404" in text
    assert "/*      /index.html  200" in text


def test_missing_netlify_secrets_skip_with_a_notice_instead_of_failing() -> None:
    text = _step_text(_job())
    assert "::notice" in text
    assert "configured=false" in text
    assert "NETLIFY_AUTH_TOKEN and NETLIFY_SITE_ID" in text
    assert "steps.credentials.outputs.configured == 'true'" in _raw()


def test_alias_is_a_safe_dns_label_of_at_most_37_characters() -> None:
    text = _step_text(_job())
    assert "pr-${pr_number}" in text
    assert "br-${slug}" in text
    assert "cut -c1-34" in text
    assert "s/[^a-z0-9]+/-/g" in text
    assert 'case "$pr_number" in' in text
    assert '"br-${GITHUB_RUN_ID}"' in text


def test_preview_url_is_parsed_and_commented_once_on_the_pull_request() -> None:
    text = _step_text(_job())
    assert "netlify-deploy.json" in text
    assert ".deploy_url // .url // empty" in text
    assert 'gh pr list --repo "$GITHUB_REPOSITORY" --head "$BRANCH"' in text
    assert "## Studio fallback preview (Netlify)" in text
    assert "gh api --method PATCH" in text
    assert "gh pr comment" in text
    assert "GITHUB_STEP_SUMMARY" in text
    assert "::notice title=Studio fallback preview::" in text


def test_fallback_never_uses_cloudflare_or_production_deploys() -> None:
    raw = _raw()
    assert "wrangler" not in raw.lower()
    assert "CLOUDFLARE_" not in raw
    assert re.search(r"(?<![A-Za-z-])--prod\b", raw) is None


def test_guide_documents_netlify_fallback_setup_limits_and_static_scope() -> None:
    guide = GUIDE.read_text(encoding="utf-8")
    assert ".github/workflows/preview-studio.yml" in guide
    assert "Studio fallback preview" in guide
    assert "gh secret set NETLIFY_AUTH_TOKEN" in guide
    assert "gh secret set NETLIFY_SITE_ID" in guide
    assert "300 credits" in guide
    assert "0 credits" in guide
    assert "20 credits per GB" in guide
    assert "/api/*" in guide and "404" in guide
    assert "browser-local" in guide


def test_living_studio_and_pr_template_point_at_the_fallback_preview() -> None:
    living = LIVING.read_text(encoding="utf-8")
    template = TEMPLATE.read_text(encoding="utf-8")
    assert "Studio fallback preview" in living
    assert "Studio fallback preview" in template
    assert "Deploy Worker" in template
