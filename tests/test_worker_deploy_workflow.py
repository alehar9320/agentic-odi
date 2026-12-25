"""The hosted Worker deploys from GitHub Actions, not Cloudflare Workers Builds.

Cloudflare's free plan includes 3,000 Workers Builds minutes per month shared by
the production branch and every non-production branch push. GitHub Actions
standard runners are free for public repositories, so the build and upload live
in `.github/workflows/deploy-worker.yml`; Cloudflare still serves the Worker
within the free daily request quota. These tests pin the wiring that keeps that
true, and the manual dashboard steps no workflow can perform.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[1]
WORKFLOW = ROOT / ".github" / "workflows" / "deploy-worker.yml"
GUIDE = ROOT / "docs" / "deployment.md"
TEMPLATE = ROOT / ".github" / "pull_request_template.md"
WRANGLER = ROOT / "wrangler.jsonc"

WORKER_INPUTS = [
    "apps/studio/**",
    "infra/cloudflare/**",
    "wrangler.jsonc",
    ".github/workflows/deploy-worker.yml",
]


def _raw() -> str:
    assert WORKFLOW.is_file(), "missing .github/workflows/deploy-worker.yml"
    return WORKFLOW.read_text(encoding="utf-8")


def _config() -> dict:
    return yaml.safe_load(_raw())


def _triggers() -> dict:
    # PyYAML reads the YAML 1.1 key `on:` as boolean True; GitHub reads it as `on`.
    config = _config()
    return config.get("on", config.get(True))


def _job(name: str) -> dict:
    return _config()["jobs"][name]


def _step_text(job: dict) -> str:
    return "\n".join(
        value
        for step in job["steps"]
        for value in (step.get("run", ""), *(step.get("env") or {}).values())
    )


def test_runs_on_main_pushes_pull_requests_and_dispatch() -> None:
    triggers = _triggers()
    assert triggers["push"]["branches"] == ["main"]
    assert triggers["pull_request"]["branches"] == ["main"]
    assert "closed" in triggers["pull_request"]["types"]
    assert "workflow_dispatch" in triggers


def test_push_filters_worker_inputs_while_pull_request_allows_cleanup() -> None:
    triggers = _triggers()
    assert triggers["push"]["paths"] == WORKER_INPUTS
    assert "paths" not in triggers["pull_request"]
    preview_text = _step_text(_job("preview"))
    for pattern in (
        "apps/studio/",
        "infra/cloudflare/",
        r"wrangler\.jsonc$",
        r"\.github/workflows/deploy-worker\.yml$",
    ):
        assert pattern in preview_text
    assert "steps.worker-inputs.outputs.changed == 'true'" in _raw()


def test_wrangler_is_pinned_and_no_third_party_deploy_action_is_used() -> None:
    config = _config()
    assert re.fullmatch(r"\d+\.\d+\.\d+", config["env"]["WRANGLER_VERSION"])
    raw = _raw()
    assert "cloudflare/wrangler-action" not in raw
    assert 'npx --yes "wrangler@${WRANGLER_VERSION}" deploy' in raw
    assert 'npx --yes "wrangler@${WRANGLER_VERSION}" preview' in raw


def test_production_deploy_only_runs_from_main_and_carries_deploy_identity() -> None:
    job = _job("deploy-production")
    assert "refs/heads/main" in job["if"]
    text = _step_text(job)
    assert '--var "COMMIT_SHA:$(git rev-parse HEAD)"' in text
    assert '--var "BUILD_ID:$(git rev-parse --short HEAD)"' in text
    assert "secrets.CLOUDFLARE_API_TOKEN" in text
    assert "secrets.CLOUDFLARE_ACCOUNT_ID" in text
    assert "https://agentic-odi.alehar.workers.dev/api/deploy" in text


def test_production_deploy_fails_loudly_when_credentials_are_missing() -> None:
    text = _step_text(_job("deploy-production"))
    assert "::error" in text
    assert "CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID" in text


def test_previews_are_for_same_repository_pull_requests_only() -> None:
    job = _job("preview")
    assert "github.event_name == 'pull_request'" in job["if"]
    assert "github.event.action != 'closed'" in job["if"]
    assert "github.event.pull_request.head.repo.full_name == github.repository" in job["if"]
    assert job["permissions"]["pull-requests"] == "write"


def test_previews_use_worker_previews_and_comment_the_url_once() -> None:
    text = _step_text(_job("preview"))
    assert "preview \\" in text
    assert '--name "$PREVIEW_NAME"' in text
    assert "WRANGLER_OUTPUT_FILE_PATH" in text
    assert ".preview_urls[0]" in text
    assert "<!-- deploy-worker-preview -->" in text
    assert "gh api --method PATCH" in text
    assert "gh pr comment" in text
    assert "--edit-last" not in text
    assert "preview secret put SIDECAR_URL" in text


def test_previews_skip_with_a_notice_when_credentials_are_missing() -> None:
    text = _step_text(_job("preview"))
    assert "::notice" in text
    assert "configured=false" in text
    assert "steps.credentials.outputs.configured == 'true'" in _raw()


def test_closed_pull_requests_delete_their_preview_and_fail_on_errors() -> None:
    job = _job("cleanup")
    assert "github.event.action == 'closed'" in job["if"]
    text = _step_text(job)
    assert 'preview delete --name "$PREVIEW_NAME" --skip-confirmation' in text
    assert 'http_code" = "404"' in text
    assert "::error" in text
    assert 'exit "$status"' in text


def test_worker_config_keeps_the_previews_block_and_build_command() -> None:
    config = WRANGLER.read_text(encoding="utf-8")
    assert '"previews": {}' in config
    assert '"command": "npm --prefix apps/studio run build"' in config


def test_the_guide_documents_the_free_tier_split_and_manual_setup() -> None:
    guide = GUIDE.read_text(encoding="utf-8")
    assert ".github/workflows/deploy-worker.yml" in guide
    assert "3,000" in guide and "100,000" in guide
    assert "gh secret set CLOUDFLARE_API_TOKEN" in guide
    assert "gh secret set CLOUDFLARE_ACCOUNT_ID" in guide
    assert "Disconnect" in guide
    assert "npx wrangler preview secret put SIDECAR_URL" in guide
    assert "gh workflow run deploy-worker.yml --ref main" in guide
    assert "Posted automatically by Cloudflare Workers Builds" not in guide
    assert "Workers Builds posts the build status and Preview URL" not in guide


def test_the_pull_request_template_points_at_the_github_actions_preview() -> None:
    template = TEMPLATE.read_text(encoding="utf-8")
    assert "`Deploy Worker` workflow" in template
    assert "No Worker-input changes" in template
    assert "Merging Worker-input changes to `main`" in template
    assert "Cloudflare Workers Builds posts the preview URL" not in template
