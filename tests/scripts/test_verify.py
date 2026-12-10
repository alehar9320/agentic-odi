from __future__ import annotations

import subprocess
from types import SimpleNamespace

import verify


def test_map_files_to_targets_python_only():
    targets = verify.map_files_to_targets(["apps/cli/main.py"])
    assert "apps/cli" in targets["python_packages"]
    assert targets["studio"] is False
    assert targets["unmapped"] == set()


def test_map_files_to_targets_studio():
    targets = verify.map_files_to_targets(["apps/studio/src/App.tsx"])
    assert targets["studio"] is True
    assert targets["python_packages"] == set()


def test_map_files_to_targets_mixed():
    targets = verify.map_files_to_targets(["apps/cli/main.py", "apps/studio/src/App.tsx"])
    assert "apps/cli" in targets["python_packages"]
    assert targets["studio"] is True


def test_map_files_to_targets_packaging_is_mapped_to_root_suite():
    # A spec edit changes the shipped binary and nothing else; the root suite is
    # the closest target, and the path must never read as unmapped.
    targets = verify.map_files_to_targets(["packaging/pyinstaller/odi.spec"])
    assert targets["unmapped"] == set()
    assert targets["tests_root"] is True


def test_map_files_to_targets_unmapped_raises_error_case():
    targets = verify.map_files_to_targets(["Makefile"])
    assert targets["unmapped"] == {"Makefile"}


def test_map_files_to_targets_docs_are_mapped():
    targets = verify.map_files_to_targets(["docs/architecture/testing.md", "AGENTS.md"])
    assert targets["unmapped"] == set()
    assert targets["tests_root"] is True


def test_map_files_to_targets_agent_docs_are_mapped():
    targets = verify.map_files_to_targets([".agents/workflows/test.md"])
    assert targets["unmapped"] == set()
    assert targets["tests_root"] is True


def test_map_files_to_targets_release_surface_files_are_mapped():
    # A release PR that only touches these files must still select a suite; the
    # version contract lives in tests/scripts/test_version_sync.py.
    targets = verify.map_files_to_targets(
        ["release-please-config.json", ".release-please-manifest.json", "wrangler.jsonc"]
    )
    assert targets["unmapped"] == set()
    assert targets["tests_root"] is True


def test_map_files_to_targets_precommit_config_is_mapped():
    # The hook config pins the ruff rev the version-parity test checks against
    # pyproject; an edit there must select the root suite, not fail unmapped.
    targets = verify.map_files_to_targets([".pre-commit-config.yaml"])
    assert targets["unmapped"] == set()
    assert targets["tests_root"] is True


def test_run_cmd_passes_the_budget_ceiling_as_timeout(monkeypatch):
    seen: dict = {}

    def fake_run(cmd, env=None, timeout=None):
        seen["timeout"] = timeout
        return SimpleNamespace(returncode=0)

    monkeypatch.setattr(verify.subprocess, "run", fake_run)
    code, _elapsed = verify.run_cmd(["true"])
    assert code == 0
    assert seen["timeout"] == verify.BUDGET_CEILING_SECONDS


def test_run_cmd_reports_a_timeout_with_124(monkeypatch):
    def fake_run(cmd, env=None, timeout=None):
        raise subprocess.TimeoutExpired(cmd, timeout)

    monkeypatch.setattr(verify.subprocess, "run", fake_run)
    code, _elapsed = verify.run_cmd(["sleep", "999"])
    assert code == 124
