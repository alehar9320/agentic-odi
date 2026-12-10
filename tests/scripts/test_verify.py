from __future__ import annotations

import subprocess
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


class _FakePopen:
    """A Popen double: records the timeout `run_cmd` asks communicate() for."""

    seen: dict = {}
    expire = False

    def __init__(self, cmd, env=None, start_new_session=None):
        self.cmd = cmd
        self.pid = 4242
        self.returncode = 0
        _FakePopen.seen["start_new_session"] = start_new_session

    def communicate(self, timeout=None):
        _FakePopen.seen["timeout"] = timeout
        if _FakePopen.expire:
            raise subprocess.TimeoutExpired(self.cmd, timeout)
        return (None, None)

    def wait(self):
        return self.returncode


def _install_fake_popen(monkeypatch, expire: bool) -> None:
    _FakePopen.seen = {}
    _FakePopen.expire = expire
    monkeypatch.setattr(verify.subprocess, "Popen", _FakePopen)


def test_run_cmd_passes_the_budget_ceiling_as_timeout(monkeypatch):
    _install_fake_popen(monkeypatch, expire=False)

    code, _elapsed = verify.run_cmd(["true"])

    assert code == 0
    assert _FakePopen.seen["timeout"] == verify.BUDGET_CEILING_SECONDS
    assert _FakePopen.seen["start_new_session"] is True


def test_run_cmd_reports_a_timeout_with_124_and_kills_the_process_group(monkeypatch):
    killed: list = []
    _install_fake_popen(monkeypatch, expire=True)
    monkeypatch.setattr(verify.os, "getpgid", lambda pid: pid)
    monkeypatch.setattr(verify.os, "killpg", lambda pgid, sig: killed.append((pgid, sig)))

    code, _elapsed = verify.run_cmd(["sleep", "999"])

    assert code == 124
    assert killed == [(4242, verify.signal.SIGKILL)]


@pytest.mark.parametrize(
    "tier,ceiling_attr",
    [("changed", "BUDGET_CEILING_SECONDS"), ("full", "FULL_BUDGET_CEILING_SECONDS")],
)
def test_run_steps_applies_the_tier_ceiling(monkeypatch, tier, ceiling_attr):
    seen: dict = {}

    def fake_run_cmd(cmd, env=None, timeout=None):
        seen["timeout"] = timeout
        return 0, 0.0

    monkeypatch.setattr(verify, "run_cmd", fake_run_cmd)
    monkeypatch.setattr(verify, "print_coverage", lambda: None)

    assert verify._run_steps(tier, [verify.Step("x", ("true",))], None) == 0
    assert seen["timeout"] == getattr(verify, ceiling_attr)
