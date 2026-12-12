from __future__ import annotations

import subprocess
import sys
from pathlib import Path

import pytest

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


def _git_repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    for args in (["init", "-q"], ["config", "user.email", "t@t"], ["config", "user.name", "t"]):
        subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)
    (repo / "f.py").write_text("x = 1\n")
    subprocess.run(["git", "add", "."], cwd=repo, check=True)
    subprocess.run(["git", "commit", "-qm", "init"], cwd=repo, check=True, capture_output=True)
    return repo


def test_get_changed_files_rejects_unresolvable_base(tmp_path, monkeypatch):
    repo = _git_repo(tmp_path)
    monkeypatch.chdir(repo)
    (repo / "f.py").write_text("x = 2\n")  # unstaged only — must NOT be selected

    with pytest.raises(ValueError, match="no-such-ref-xyz"):
        verify.get_changed_files("no-such-ref-xyz", "HEAD")


def test_get_changed_files_returns_the_committed_diff(tmp_path, monkeypatch):
    repo = _git_repo(tmp_path)
    monkeypatch.chdir(repo)
    (repo / "f.py").write_text("x = 2\n")
    subprocess.run(["git", "commit", "-qam", "change"], cwd=repo, check=True, capture_output=True)

    assert verify.get_changed_files("HEAD~1", "HEAD") == ["f.py"]


def test_run_cmd_enforces_the_budget_ceiling(monkeypatch):
    monkeypatch.setattr(verify, "BUDGET_CEILING_SECONDS", 1)

    code, elapsed = verify.run_cmd([sys.executable, "-c", "import time; time.sleep(5)"])

    assert code == 124
    assert elapsed < 5
