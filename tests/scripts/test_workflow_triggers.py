"""The release workflows must be triggered by the release itself.

release-please publishes through the GitHub API, which does not emit a
`push` event for the tag. A workflow that only listens for `push: tags`
never runs for an automated release — the failure that left every release
from 0.7.0 to 0.12.0 without desktop bundles. These locks keep the trigger,
the manifest verification, and the App-credentials guard from silently
disappearing.
"""

from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github" / "workflows"


def _workflow(name: str) -> str:
    return (WORKFLOWS / name).read_text(encoding="utf-8")


def test_release_workflow_triggers_on_published_release() -> None:
    text = _workflow("release.yml")
    assert "release:" in text
    assert "types: [published]" in text


def test_tauri_release_workflow_triggers_on_published_release() -> None:
    text = _workflow("tauri-release.yml")
    assert "release:" in text
    assert "types: [published]" in text


def test_tauri_release_verify_job_checks_every_platform_signed() -> None:
    verify = _workflow("tauri-release.yml").split("\n  verify:\n", 1)[1]
    for key in ("linux-x86_64", "windows-x86_64", "darwin-aarch64", "darwin-x86_64"):
        assert key in verify, f"verify job does not mention {key}"
    assert "signature" in verify
    assert "exit 1" in verify, "the verify job must fail the release, not warn"


def test_tauri_release_publishes_the_manifest_it_verifies() -> None:
    """The verify job checks a latest.json nothing used to write.

    Tauri's action attaches the bundles and their .sig files but never produced
    `latest.json`, so the release had nothing for the updater to fetch. A
    `manifest` job must write it from the attached bundles' signatures, sign it,
    and attach it before `verify` runs.
    """
    workflow = _workflow("tauri-release.yml")
    assert "\n  manifest:\n" in workflow, "there must be a job that writes latest.json"
    manifest_job = workflow.split("\n  manifest:\n", 1)[1].split("\n  verify:\n", 1)[0]
    assert "scripts/release_manifest.py write" in manifest_job
    assert "--discover" in manifest_job, "the bundles' names are discovered, not spelled out"
    assert "tauri signer sign" in manifest_job, "the manifest itself must be signed"
    assert "gh release upload" in manifest_job
    assert "latest.json.sig" in manifest_job

    verify_job = workflow.split("\n  verify:\n", 1)[1]
    assert "needs: [build, manifest, resolve, preflight]" in verify_job, (
        "verify must wait for the manifest (and the signing preflight that gates it)"
    )
    assert "release_manifest.py verify" in verify_job
    assert "--release-please-manifest" in verify_job, (
        "the tag is cross-checked against release-please"
    )


def test_release_please_workflow_guards_on_app_credentials() -> None:
    text = _workflow("release-please.yml")
    assert "Check for GitHub App credentials" in text
    assert "RELEASE_PLEASE_APP_CLIENT_ID" in text
    assert "RELEASE_PLEASE_APP_PRIVATE_KEY" in text


def test_release_please_arms_auto_merge_when_the_release_pr_is_created_or_updated() -> None:
    """`prs_created` already covers updated release PRs, so one condition is enough.

    googleapis/release-please-action derives `prs_created` from the list its
    `createPullRequests()` call returns, and that call yields a pull request when
    it opened *or* updated one (an unchanged one is dropped). The boolean is
    therefore the "created or updated" signal this step needs. A second
    `|| prs != ''` test can never be what makes the step run, because `prs` is
    only set when that same list is non-empty. This lock exists because the
    opposite was assumed once: the condition was widened to "fix" auto-merge on
    updated release PRs, which changed no behaviour and misdescribed the action.
    """
    text = _workflow("release-please.yml")
    auto_merge = text.split("Arm auto-merge on the release PR", 1)[1]
    condition = next(
        line.strip() for line in auto_merge.splitlines() if line.strip().startswith("if:")
    )

    assert condition == "if: steps.release.outputs.prs_created == 'true'"
    # The step loops over the very output the boolean is derived from, so a PR
    # release-please updated is armed exactly like one it just opened.
    assert "PRS: ${{ steps.release.outputs.prs }}" in auto_merge


def test_release_please_supports_manual_workflow_dispatch() -> None:
    text = _workflow("release-please.yml")
    triggers = text.split("\njobs:\n", 1)[0]
    assert "workflow_dispatch:" in triggers


def test_release_please_falls_back_when_app_token_creation_fails() -> None:
    text = _workflow("release-please.yml")
    after_app_token = text.split("Create GitHub App token", 1)[1]
    app_token_step, rest = after_app_token.split("\n      - name:", 1)

    assert "continue-on-error: true" in app_token_step
    assert "steps.app-token.outcome != 'success'" in rest
    assert "::warning" in rest
    assert "installed" in rest.lower()
    assert "GITHUB_TOKEN" in rest

    release_step = rest.split("Arm auto-merge on the release PR", 1)[0]
    auto_merge_step = rest.split("Arm auto-merge on the release PR", 1)[1]
    assert "token: ${{ steps.app-token.outputs.token || github.token }}" in release_step
    assert "GH_TOKEN: ${{ steps.app-token.outputs.token || github.token }}" in auto_merge_step


def test_tauri_release_only_exports_apple_signing_env_when_certificate_is_set() -> None:
    text = _workflow("tauri-release.yml")
    build_job = text.split("\n  build:\n", 1)[1].split("\n  verify:\n", 1)[0]
    before_attach, attach_step = build_job.split("- name: Build and attach release", 1)

    assert "APPLE_CERTIFICATE:" not in attach_step
    assert '-z "$APPLE_CERTIFICATE"' in before_attach
    assert "GITHUB_ENV" in before_attach
