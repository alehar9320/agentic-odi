"""External GitHub Actions are pinned to immutable commits.

A version tag such as ``actions/checkout@v7`` is a mutable reference: the
upstream repository can move it to different code without any change here,
and that code runs with this repository's token. Every external action is
therefore pinned to a full commit SHA with the readable tag in a comment, so
Dependabot can still propose updates.
"""

from __future__ import annotations

import re
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
GITHUB = ROOT / ".github"

USES = re.compile(r"uses:\s*(?P<target>[^\s#]+)(?P<rest>.*)$")
COMMIT_SHA = re.compile(r"^[0-9a-f]{40}$")
VERSION_COMMENT = re.compile(r"#\s*\S+")


def _workflow_files() -> list[Path]:
    return sorted((GITHUB / "workflows").glob("*.yml")) + sorted(
        (GITHUB / "actions").rglob("action.yml")
    )


def _uses_lines() -> list[tuple[Path, int, str, str]]:
    """Every ``uses:`` reference as (file, line number, target, trailing text)."""
    found = []
    for path in _workflow_files():
        for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
            match = USES.search(line)
            if match:
                found.append((path, number, match.group("target"), match.group("rest")))
    return found


def _external(target: str) -> bool:
    return not (target.startswith("./") or target.startswith("docker://"))


def test_every_external_action_is_pinned_to_a_full_commit_sha() -> None:
    unpinned = [
        f"{path.relative_to(ROOT)}:{number} uses {target}"
        for path, number, target, _ in _uses_lines()
        if _external(target) and not COMMIT_SHA.match(target.split("@")[-1])
    ]
    assert not unpinned, "mutable action references:\n" + "\n".join(unpinned)


def test_every_pin_keeps_the_human_readable_version_comment() -> None:
    missing = [
        f"{path.relative_to(ROOT)}:{number} {target}"
        for path, number, target, rest in _uses_lines()
        if _external(target) and not VERSION_COMMENT.search(rest)
    ]
    assert not missing, "pins without a version comment:\n" + "\n".join(missing)


def test_local_actions_stay_referenced_by_path() -> None:
    local = [target for _, _, target, _ in _uses_lines() if target.startswith("./")]
    assert "./.github/actions/setup" in local


def test_dependabot_keeps_the_pins_current() -> None:
    config = yaml.safe_load((GITHUB / "dependabot.yml").read_text(encoding="utf-8"))
    entries = [
        update for update in config["updates"] if update["package-ecosystem"] == "github-actions"
    ]
    assert entries, "no github-actions entry in dependabot.yml"
    assert any(update["directory"] == "/" for update in entries)
