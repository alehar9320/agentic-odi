from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path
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
    calls: list[tuple[list[str], bool | None]] = []

    def fake_run(cmd, capture_output=None, text=None, check=False, **_kwargs):
        calls.append((cmd, text))
        if "ls-files" in cmd:
            return SimpleNamespace(
                returncode=0,
                stdout=b"new.py\0a.py\0apps/cli/caf\xc3\xa9.py\0apps/cli/odd\rname.py\0",
            )
        if "diff" in cmd:
            return SimpleNamespace(returncode=0, stdout=b"a.py\0")
        return SimpleNamespace(returncode=0, stdout="")

    monkeypatch.setattr(verify.subprocess, "run", fake_run)

    assert verify.get_changed_files() == [
        "a.py",
        "apps/cli/café.py",
        "apps/cli/odd\rname.py",
        "new.py",
    ]
    ls_cmd, ls_text = next(entry for entry in calls if "ls-files" in entry[0])
    assert ls_cmd == ["git", "ls-files", "--others", "--exclude-standard", "-z"]
    assert ls_text is False
    diff_cmd, diff_text = next(entry for entry in calls if "diff" in entry[0])
    assert diff_cmd == ["git", "diff", "--name-only", "-z", "origin/main...HEAD"]
    assert diff_text is False


@pytest.mark.parametrize("failure", ["nonzero", "exception"])
def test_get_changed_files_reports_untracked_enumeration_failure(monkeypatch, failure):
    def fake_run(cmd, capture_output=None, text=None, check=False, **_kwargs):
        if "ls-files" in cmd:
            if failure == "nonzero":
                return SimpleNamespace(
                    returncode=1, stdout=b"", stderr=b"fatal: index file corrupt"
                )
            raise OSError("git unavailable")
        if "diff" in cmd:
            return SimpleNamespace(returncode=0, stdout=b"a.py\0")
        return SimpleNamespace(returncode=0, stdout="")

    monkeypatch.setattr(verify.subprocess, "run", fake_run)

    with pytest.raises(ValueError, match="cannot list untracked files"):
        verify.get_changed_files()


def test_verify_tiers_stop_when_untracked_listing_fails(monkeypatch, capsys):
    def fake_run(cmd, capture_output=None, text=None, check=False, **_kwargs):
        if "ls-files" in cmd:
            return SimpleNamespace(returncode=1, stdout=b"", stderr=b"fatal: index file corrupt")
        if "diff" in cmd:
            return SimpleNamespace(returncode=0, stdout=b"docs/testing.md\0")
        return SimpleNamespace(returncode=0, stdout="")

    run_cmd_calls: list[tuple] = []
    monkeypatch.setattr(verify.subprocess, "run", fake_run)
    monkeypatch.setattr(verify, "run_cmd", lambda *a, **kw: run_cmd_calls.append(a) or (0, 0.0))

    assert verify.verify_changed() == 1
    assert verify.verify_default() == 1
    out = capsys.readouterr().out
    assert "cannot list untracked files: fatal: index file corrupt" in out
    assert run_cmd_calls == []


def test_get_changed_files_returns_empty_for_clean_diff(monkeypatch):
    def fake_run(cmd, capture_output=None, text=None, check=False, **_kwargs):
        return SimpleNamespace(returncode=0, stdout="" if text else b"")

    monkeypatch.setattr(verify.subprocess, "run", fake_run)

    assert verify.get_changed_files() == []


def test_get_changed_files_rejects_pending_tracked_changes_on_empty_diff(monkeypatch):
    # An untracked file must not turn an empty committed diff into a pass while
    # a tracked edit is pending outside the comparison.
    def fake_run(cmd, capture_output=None, text=None, check=False, **_kwargs):
        if "ls-files" in cmd:
            return SimpleNamespace(returncode=0, stdout=b"new.py\0")
        if cmd == ["git", "diff", "--name-only", "-z", "HEAD"]:
            return SimpleNamespace(returncode=0, stdout=b"apps/studio/src/App.tsx\0")
        return SimpleNamespace(returncode=0, stdout="" if text else b"")

    monkeypatch.setattr(verify.subprocess, "run", fake_run)

    with pytest.raises(ValueError, match="tracked changes outside the committed diff"):
        verify.get_changed_files()


def test_get_changed_files_ignores_ignored_junk_and_keeps_non_ascii_names(tmp_path, monkeypatch):
    repo = tmp_path / "repo"
    repo.mkdir()
    for args in (
        ["init", "-q"],
        ["config", "user.email", "t@t"],
        ["config", "user.name", "t"],
        ["config", "commit.gpgsign", "false"],
    ):
        subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True)
    (repo / "tracked.py").write_text("x = 1\n")
    (repo / ".gitignore").write_text(".qoder/\nbuild/\n")
    subprocess.run(["git", "add", "."], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-qm", "init"], cwd=repo, check=True, capture_output=True)
    (repo / "tracked.py").write_text("x = 2\n")
    subprocess.run(["git", "commit", "-qam", "change"], cwd=repo, check=True, capture_output=True)
    (repo / ".qoder").mkdir()
    (repo / ".qoder" / "junk.py").write_text("junk\n")
    (repo / "build").mkdir()
    (repo / "build" / "out.py").write_text("junk\n")
    (repo / "apps" / "cli").mkdir(parents=True)
    (repo / "apps" / "cli" / "new.py").write_text("new\n")
    (repo / "café.py").write_text("unicode\n")
    monkeypatch.chdir(repo)

    assert verify.get_changed_files("HEAD~1", "HEAD") == [
        "apps/cli/new.py",
        "café.py",
        "tracked.py",
    ]


def test_get_changed_files_preserves_untracked_and_committed_non_ascii_and_cr_names(
    tmp_path, monkeypatch
):
    repo = _git_repo(tmp_path)
    (repo / "apps" / "cli").mkdir(parents=True)
    (repo / "apps" / "cli" / "committed\rfile.py").write_text("committed = 1\n")
    subprocess.run(["git", "add", "."], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-qm", "cr file"], cwd=repo, check=True, capture_output=True)

    (repo / "apps" / "cli" / "café.py").write_text("unicode = 1\n")
    (repo / "apps" / "cli" / "odd\rname.py").write_text("cr = 1\n")
    monkeypatch.chdir(repo)

    assert verify.get_changed_files("HEAD~1", "HEAD") == [
        "apps/cli/café.py",
        "apps/cli/committed\rfile.py",
        "apps/cli/odd\rname.py",
    ]


def test_main_rejects_combined_tier_flags(monkeypatch):
    called = []
    monkeypatch.setattr(verify, "verify_changed", lambda *a: called.append(a) or 0)
    monkeypatch.setattr(verify, "verify_default", lambda *a: called.append(a) or 0)

    with pytest.raises(SystemExit) as excinfo:
        verify.main(["--changed", "--default"])

    assert excinfo.value.code == 2
    assert called == []


def test_main_reports_selection_failure(monkeypatch, capsys):
    def fail(*_args):
        raise ValueError("cannot list untracked files: fatal: index file corrupt")

    monkeypatch.setattr(verify, "verify_changed", fail)

    assert verify.main(["--changed"]) == 1
    assert "cannot list untracked files: fatal: index file corrupt" in capsys.readouterr().out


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


def _git_repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir()
    for args in (
        ["init", "-q"],
        ["config", "user.email", "t@t"],
        ["config", "user.name", "t"],
        ["config", "commit.gpgsign", "false"],
    ):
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


def test_tiers_fail_loud_on_an_unresolvable_base(tmp_path, monkeypatch, capsys):
    repo = _git_repo(tmp_path)
    monkeypatch.chdir(repo)
    calls: list[tuple] = []
    monkeypatch.setattr(verify, "run_cmd", lambda *args, **kwargs: calls.append(args) or (0, 0.0))

    assert verify.verify_changed("no-such-ref-xyz", "HEAD") == 1
    assert verify.verify_default("no-such-ref-xyz", "HEAD") == 1

    out = capsys.readouterr().out
    assert "no-such-ref-xyz" in out
    assert "Fetch the base ref" in out
    assert calls == []


def test_get_changed_files_returns_the_committed_diff(tmp_path, monkeypatch):
    repo = _git_repo(tmp_path)
    monkeypatch.chdir(repo)
    (repo / "f.py").write_text("x = 2\n")
    subprocess.run(["git", "commit", "-qam", "change"], cwd=repo, check=True, capture_output=True)

    assert verify.get_changed_files("HEAD~1", "HEAD") == ["f.py"]


def test_get_changed_files_rejects_a_failed_diff(tmp_path, monkeypatch):
    repo = _git_repo(tmp_path)
    base = subprocess.run(
        ["git", "rev-parse", "HEAD"], cwd=repo, check=True, capture_output=True, text=True
    ).stdout.strip()
    subprocess.run(
        ["git", "checkout", "--orphan", "other", "-q"],
        cwd=repo,
        check=True,
        capture_output=True,
    )
    (repo / "f.py").unlink()
    (repo / "g.py").write_text("y = 1\n")
    subprocess.run(["git", "add", "-A"], cwd=repo, check=True, capture_output=True)
    subprocess.run(["git", "commit", "-qm", "orphan"], cwd=repo, check=True, capture_output=True)
    monkeypatch.chdir(repo)

    with pytest.raises(ValueError, match="cannot diff"):
        verify.get_changed_files(base, "HEAD")


def test_plan_full_runs_pytest_with_auto_workers():
    step = next(step for step in verify.plan_full() if step.name == "pytest (all)")

    assert step.argv[-2:] == ("-n", "auto")


@pytest.mark.client_process
def test_run_cmd_enforces_the_budget_ceiling(monkeypatch):
    monkeypatch.setattr(verify, "BUDGET_CEILING_SECONDS", 1)

    code, elapsed = verify.run_cmd([sys.executable, "-c", "import time; time.sleep(5)"])

    assert code == 124
    assert elapsed < 5


@pytest.mark.client_process
def test_run_cmd_kills_descendants_on_timeout(tmp_path, monkeypatch):
    marker = tmp_path / "heartbeat.log"
    descendant = tmp_path / "descendant.py"
    descendant.write_text(
        "import signal, sys, time\n"
        "from pathlib import Path\n"
        "if sys.platform != 'win32':\n"
        "    signal.signal(signal.SIGTERM, signal.SIG_IGN)\n"
        f"with Path({str(marker)!r}).open('w') as handle:\n"
        "    while True:\n"
        "        handle.write('x')\n"
        "        handle.flush()\n"
        "        time.sleep(0.05)\n"
    )
    launcher = tmp_path / "launcher.py"
    launcher.write_text(
        "import subprocess, sys, time\n"
        f"subprocess.Popen([sys.executable, {str(descendant)!r}])\n"
        "time.sleep(10)\n"
    )
    monkeypatch.setattr(verify, "BUDGET_CEILING_SECONDS", 1)

    code, elapsed = verify.run_cmd([sys.executable, str(launcher)])

    assert code == 124
    assert elapsed < 5
    size_after_timeout = marker.stat().st_size
    assert size_after_timeout > 0
    time.sleep(0.4)
    assert marker.stat().st_size == size_after_timeout


def test_terminate_process_tree_nt_falls_back_to_kill_when_taskkill_fails(monkeypatch):
    monkeypatch.setattr(verify.os, "name", "nt")
    run_calls: list[dict[str, object]] = []

    def fake_run(cmd, **kwargs):
        run_calls.append({"cmd": cmd, **kwargs})
        return subprocess.CompletedProcess(cmd, returncode=128)

    monkeypatch.setattr(verify.subprocess, "run", fake_run)

    class FakeProc:
        pid = 4321

        def __init__(self) -> None:
            self.kill_calls = 0
            self.wait_timeouts: list[object] = []

        def kill(self) -> None:
            self.kill_calls += 1

        def wait(self, timeout=None) -> int:
            self.wait_timeouts.append(timeout)
            return 1

    proc = FakeProc()
    verify._terminate_process_tree(proc)

    assert len(run_calls) == 1
    assert run_calls[0]["cmd"] == ["taskkill", "/T", "/F", "/PID", "4321"]
    assert run_calls[0]["timeout"] == 5
    assert proc.kill_calls == 1
    assert proc.wait_timeouts == [5]


def test_terminate_process_tree_nt_bounds_wait_on_timeout(monkeypatch):
    monkeypatch.setattr(verify.os, "name", "nt")
    monkeypatch.setattr(
        verify.subprocess,
        "run",
        lambda cmd, **kwargs: subprocess.CompletedProcess(cmd, returncode=0),
    )

    class FakeProc:
        pid = 9876

        def __init__(self) -> None:
            self.kill_calls = 0
            self.wait_timeouts: list[object] = []

        def kill(self) -> None:
            self.kill_calls += 1

        def wait(self, timeout=None) -> int:
            self.wait_timeouts.append(timeout)
            if len(self.wait_timeouts) == 1:
                raise subprocess.TimeoutExpired(cmd="fake", timeout=timeout or 5)
            return 1

    proc = FakeProc()
    verify._terminate_process_tree(proc)

    assert proc.kill_calls == 1
    assert proc.wait_timeouts == [5, 5]
