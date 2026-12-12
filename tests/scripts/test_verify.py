from __future__ import annotations

from types import SimpleNamespace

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


def test_get_changed_files_includes_untracked_files(monkeypatch):
    # A brand-new file its author has not `git add`ed yet is still a touched
    # file: the gate must select checks for it, not report a clean diff.

    def fake_run(cmd, capture_output=None, text=None, check=False, **_kwargs):
        if "ls-files" in cmd:
            return SimpleNamespace(returncode=0, stdout="new.py\na.py\n")
        return SimpleNamespace(returncode=0, stdout="a.py\n")

    monkeypatch.setattr(verify.subprocess, "run", fake_run)

    assert verify.get_changed_files() == ["a.py", "new.py"]


def test_main_rejects_combined_tier_flags(monkeypatch):
    called = []
    monkeypatch.setattr(verify, "verify_changed", lambda *a: called.append(a) or 0)
    monkeypatch.setattr(verify, "verify_default", lambda *a: called.append(a) or 0)

    with pytest.raises(SystemExit) as excinfo:
        verify.main(["--changed", "--default"])

    assert excinfo.value.code == 2
    assert called == []


def test_map_files_to_targets_release_surface_files_are_mapped():
    # A release PR that only touches these files must still select a suite; the
    # version contract lives in tests/scripts/test_version_sync.py.
    targets = verify.map_files_to_targets(
        ["release-please-config.json", ".release-please-manifest.json", "wrangler.jsonc"]
    )
    assert targets["unmapped"] == set()
    assert targets["tests_root"] is True
