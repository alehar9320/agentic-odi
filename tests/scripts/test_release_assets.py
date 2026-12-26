"""Unit tests for scripts/release_assets.py.

The gate decides whether a release is missing assets. It is pure (given the
release's asset names) except for ``_fetch_release``, so these tests cover the
pure helpers plus the CLI's output contract with ``gh`` monkeypatched.
"""

from __future__ import annotations

import json
import subprocess

import release_assets
from release_assets import (
    CLI_TARGETS,
    STUDIO_PLATFORM_KEYS,
    expected_cli_assets,
    main,
    manifest_gaps,
    missing_assets,
    should_build,
    should_publish_instructions,
    version_of,
)


def test_version_of_strips_a_leading_v_only():
    assert version_of("v0.12.0") == "0.12.0"
    assert version_of("0.12.0") == "0.12.0"
    # `lstrip("v")` would eat the whole string here; `removeprefix` must not.
    assert version_of("vv1.2.3") == "v1.2.3"


def test_expected_cli_assets_cover_every_target_plus_support_files():
    names = expected_cli_assets("0.12.0")
    for target in CLI_TARGETS:
        ext = ".zip" if target.startswith("windows") else ".tar.gz"
        assert f"odi_0.12.0_{target}{ext}" in names
    assert "checksums.txt" in names
    assert "checksums.txt.minisig" in names
    assert "install.sh" in names
    assert "install.ps1" in names


def test_missing_cli_assets_reports_every_absent_name():
    present = ["odi_0.12.0_linux_x86_64.tar.gz", "checksums.txt"]
    missing = missing_assets("cli", "0.12.0", present)
    assert "odi_0.12.0_linux_x86_64.tar.gz" not in missing
    assert "checksums.txt" not in missing
    assert "odi_0.12.0_windows_x86_64.zip" in missing
    assert "install.sh" in missing
    assert "install.ps1" in missing


def test_missing_cli_assets_is_empty_for_a_complete_release():
    assert missing_assets("cli", "0.12.0", expected_cli_assets("0.12.0")) == []


def test_missing_studio_assets_keys_on_installer_type():
    # Desktop bundle names embed the product name and version, so the gate only
    # requires one asset per installer type.
    present = [
        "Agentic ODI Living Studio_0.12.0_amd64.deb",
        "Agentic ODI Living Studio_0.12.0_x86_64.AppImage",
    ]
    missing = missing_assets("studio", "0.12.0", present)
    assert "*.dmg" in missing
    assert "*.exe" in missing
    assert "*.deb" not in missing
    assert "*.AppImage" not in missing


def _complete_manifest(version: str = "0.12.0") -> dict:
    return {
        "version": version,
        "platforms": {
            key: {
                "url": f"https://github.com/alehar9320/agentic-odi/releases/download/v{version}/{key}",
                "signature": f"sig-{key}",
            }
            for key in STUDIO_PLATFORM_KEYS
        },
    }


def test_missing_studio_assets_requires_the_updater_manifest_and_sig():
    # Bundles without latest.json and latest.json.sig cannot update anybody; a
    # release carrying every installer type without both is incomplete and must
    # rebuild instead of being pronounced complete.
    present = [
        "studio_0.12.0_amd64.deb",
        "studio_0.12.0_amd64.AppImage",
        "studio_0.12.0_universal.dmg",
        "studio_0.12.0_x64-setup.exe",
    ]
    missing = missing_assets("studio", "0.12.0", present)
    assert "latest.json" in missing
    assert "latest.json.sig" in missing
    assert "latest.json.sig" in missing_assets("studio", "0.12.0", present + ["latest.json"])
    assert (
        missing_assets(
            "studio",
            "0.12.0",
            present + ["latest.json", "latest.json.sig"],
            manifest=_complete_manifest("0.12.0"),
        )
        == []
    )


def test_missing_studio_assets_rejects_a_partial_or_mismatched_manifest():
    present = [
        "studio_0.12.0_amd64.deb",
        "studio_0.12.0_amd64.AppImage",
        "studio_0.12.0_universal.dmg",
        "studio_0.12.0_x64-setup.exe",
        "latest.json",
        "latest.json.sig",
    ]
    partial = {
        "version": "0.12.0",
        "platforms": {
            "linux-x86_64": {"url": "https://example.test/a.AppImage", "signature": "sig"},
        },
    }
    missing = missing_assets("studio", "0.12.0", present, manifest=partial)
    assert "latest.json(windows-x86_64)" in missing
    assert "latest.json(darwin-aarch64)" in missing
    assert "latest.json(darwin-x86_64)" in missing
    assert "latest.json(linux-x86_64)" not in missing

    wrong_version = _complete_manifest("0.11.0")
    assert "latest.json(version)" in manifest_gaps("0.12.0", wrong_version)

    unsigned_platform = _complete_manifest("0.12.0")
    unsigned_platform["platforms"]["darwin-aarch64"]["signature"] = ""
    assert manifest_gaps("0.12.0", unsigned_platform) == ["latest.json(darwin-aarch64)"]


def test_should_build_only_when_something_is_missing_or_forced():
    assert should_build(["install.sh"], force=False) is True
    assert should_build([], force=False) is False
    assert should_build([], force=True) is True


def test_should_publish_instructions_when_built_or_still_missing():
    assert should_publish_instructions(build=True, instructions_present=True) is True
    assert should_publish_instructions(build=True, instructions_present=False) is True
    # The self-heal case: assets are fine but the page has no instructions yet.
    assert should_publish_instructions(build=False, instructions_present=False) is True
    assert should_publish_instructions(build=False, instructions_present=True) is False


def _release_payload(assets: list[str], body: str = "") -> str:
    return json.dumps({"assets": [{"name": n} for n in assets], "body": body})


def test_main_gates_a_complete_release_to_a_no_op(monkeypatch, capsys):
    def fake_run(cmd, **kwargs):
        class R:
            stdout = _release_payload(expected_cli_assets("0.12.0"))

        return R()

    monkeypatch.setattr(subprocess, "run", fake_run)
    rc = main(["--stream", "cli", "--tag", "v0.12.0", "--repo", "alehar9320/agentic-odi"])
    assert rc == 0
    out = capsys.readouterr().out
    assert "tag=v0.12.0" in out
    assert "version=0.12.0" in out
    assert "should_build=false" in out


def test_main_builds_a_release_with_no_assets(monkeypatch, capsys):
    def fake_run(cmd, **kwargs):
        class R:
            stdout = _release_payload([])

        return R()

    monkeypatch.setattr(subprocess, "run", fake_run)
    rc = main(["--stream", "cli", "--tag", "v0.12.0", "--repo", "alehar9320/agentic-odi"])
    assert rc == 0
    out = capsys.readouterr().out
    assert "should_build=true" in out
    assert "should_publish=true" in out
    assert (
        "download_base=https://github.com/alehar9320/agentic-odi/releases/download/v0.12.0" in out
    )


def test_main_builds_when_the_tag_has_no_release_yet(monkeypatch, capsys):
    def fake_run(cmd, **kwargs):
        raise subprocess.CalledProcessError(1, cmd)

    monkeypatch.setattr(subprocess, "run", fake_run)
    rc = main(["--stream", "cli", "--tag", "v0.13.0", "--repo", "alehar9320/agentic-odi"])
    assert rc == 0
    assert "should_build=true" in capsys.readouterr().out


def test_main_force_rebuilds_a_complete_release(monkeypatch, capsys):
    def fake_run(cmd, **kwargs):
        class R:
            stdout = _release_payload(expected_cli_assets("0.12.0"))

        return R()

    monkeypatch.setattr(subprocess, "run", fake_run)
    rc = main(
        [
            "--stream",
            "cli",
            "--tag",
            "v0.12.0",
            "--repo",
            "alehar9320/agentic-odi",
            "--force",
        ]
    )
    assert rc == 0
    assert "should_build=true" in capsys.readouterr().out


def test_main_publishes_instructions_when_assets_are_complete_but_body_is_bare(monkeypatch, capsys):
    def fake_run(cmd, **kwargs):
        class R:
            stdout = _release_payload(expected_cli_assets("0.12.0"), body="# Changelog\n")

        return R()

    monkeypatch.setattr(subprocess, "run", fake_run)
    rc = main(["--stream", "cli", "--tag", "v0.12.0", "--repo", "alehar9320/agentic-odi"])
    assert rc == 0
    out = capsys.readouterr().out
    assert "should_build=false" in out
    assert "should_publish=true" in out


def test_main_requires_a_repo(monkeypatch, capsys):
    monkeypatch.delenv("GITHUB_REPOSITORY", raising=False)
    rc = main(["--stream", "cli", "--tag", "v0.12.0"])
    assert rc == 2
    assert "required" in capsys.readouterr().err


def test_main_studio_rebuilds_when_latest_json_is_partial_and_skips_when_complete(
    monkeypatch, capsys
):
    studio_assets = [
        "studio_0.12.0_amd64.deb",
        "studio_0.12.0_amd64.AppImage",
        "studio_0.12.0_aarch64.dmg",
        "studio_0.12.0_x64-setup.exe",
        "latest.json",
        "latest.json.sig",
    ]
    partial_manifest = {
        "version": "0.12.0",
        "platforms": {
            "linux-x86_64": {"url": "https://example.test/a.AppImage", "signature": "sig"},
        },
    }

    def fake_run_partial(cmd, **kwargs):
        class R:
            stdout = (
                _release_payload(studio_assets) if cmd[0] == "gh" else json.dumps(partial_manifest)
            )

        return R()

    monkeypatch.setattr(subprocess, "run", fake_run_partial)
    rc = main(["--stream", "studio", "--tag", "v0.12.0", "--repo", "alehar9320/agentic-odi"])
    assert rc == 0
    out = capsys.readouterr().out
    assert "should_build=true" in out
    assert "latest.json(darwin-aarch64)" in out

    def fake_run_complete(cmd, **kwargs):
        class R:
            stdout = (
                _release_payload(studio_assets)
                if cmd[0] == "gh"
                else json.dumps(_complete_manifest("0.12.0"))
            )

        return R()

    monkeypatch.setattr(subprocess, "run", fake_run_complete)
    rc = main(["--stream", "studio", "--tag", "v0.12.0", "--repo", "alehar9320/agentic-odi"])
    assert rc == 0
    out = capsys.readouterr().out
    assert "should_build=false" in out


def test_main_studio_rebuilds_when_latest_json_download_fails(monkeypatch, capsys):
    studio_assets = [
        "studio_0.12.0_amd64.deb",
        "studio_0.12.0_amd64.AppImage",
        "studio_0.12.0_aarch64.dmg",
        "studio_0.12.0_x64-setup.exe",
        "latest.json",
        "latest.json.sig",
    ]

    def fake_run(cmd, **kwargs):
        if cmd[0] == "curl":
            raise subprocess.CalledProcessError(22, cmd)

        class R:
            stdout = _release_payload(studio_assets)

        return R()

    monkeypatch.setattr(subprocess, "run", fake_run)
    rc = main(["--stream", "studio", "--tag", "v0.12.0", "--repo", "alehar9320/agentic-odi"])
    assert rc == 0
    assert "should_build=true" in capsys.readouterr().out


def test_fetch_manifest_treats_invalid_utf8_as_unreadable(monkeypatch) -> None:
    def fake_run(_args: list[str]):
        raise UnicodeDecodeError("utf-8", b"\xff", 0, 1, "invalid start byte")

    monkeypatch.setattr(release_assets, "_run", fake_run)
    assert release_assets._fetch_manifest("owner/repo", "v0.1.0", {}) == {}
