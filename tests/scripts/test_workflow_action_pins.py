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

USES = re.compile(
    r"""(?:^|[\s-])["']?uses["']?\s*:\s*["']?(?P<target>[^\s"'#]+)["']?(?P<rest>.*)$"""
)
COMMIT_SHA = re.compile(r"^[0-9a-f]{40}$")
VERSION_COMMENT = re.compile(r"#\s*(?:v?\d+(?:\.\d+)*(?:-[0-9A-Za-z.-]+)?|stable|nightly|beta)\b")

# Actions that read their configuration out of the ``@ref`` they were called
# with, so a commit pin drops the version the ref used to carry. Each one must
# name that configuration explicitly instead.
REF_DRIVEN_ACTIONS = frozenset({"dtolnay/rust-toolchain"})


def _workflow_files() -> list[Path]:
    workflows = list((GITHUB / "workflows").glob("*.yml")) + list(
        (GITHUB / "workflows").glob("*.yaml")
    )
    actions = list((GITHUB / "actions").rglob("action.yml")) + list(
        (GITHUB / "actions").rglob("action.yaml")
    )
    return sorted(workflows) + sorted(actions)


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


def _steps() -> list[tuple[Path, dict]]:
    """Every mapping carrying a ``uses`` key, with the file it came from."""
    found = []
    for path in _workflow_files():
        document = yaml.safe_load(path.read_text(encoding="utf-8"))
        stack = [document]
        while stack:
            node = stack.pop()
            if isinstance(node, dict):
                if "uses" in node:
                    found.append((path, node))
                stack.extend(node.values())
            elif isinstance(node, list):
                stack.extend(node)
    return found


def test_every_external_action_is_pinned_to_a_full_commit_sha() -> None:
    unpinned = []
    for path, step in _steps():
        target = str(step["uses"])
        if _external(target) and not COMMIT_SHA.match(target.split("@")[-1]):
            unpinned.append(f"{path.relative_to(ROOT)} uses {target}")
    assert not unpinned, "mutable action references:\n" + "\n".join(unpinned)


def test_every_pin_keeps_the_human_readable_version_comment() -> None:
    missing = [
        f"{path.relative_to(ROOT)}:{number} {target}"
        for path, number, target, rest in _uses_lines()
        if _external(target) and not VERSION_COMMENT.search(rest)
    ]
    assert not missing, "pins without a version comment:\n" + "\n".join(missing)


def test_local_actions_stay_referenced_by_path() -> None:
    local = [str(step["uses"]) for _, step in _steps() if str(step["uses"]).startswith("./")]
    assert "./.github/actions/setup" in local


def test_dependabot_keeps_the_pins_current() -> None:
    config = yaml.safe_load((GITHUB / "dependabot.yml").read_text(encoding="utf-8"))
    entries = [
        update for update in config["updates"] if update["package-ecosystem"] == "github-actions"
    ]
    assert entries, "no github-actions entry in dependabot.yml"
    directories = {update["directory"].lstrip("/") for update in entries}
    assert "" in directories, "no github-actions entry for .github/workflows"

    # `directory: /` only covers workflows, so a composite action that pins an
    # external action needs an entry of its own or that pin never gets an
    # update pull request. A composite action with no external step needs none.
    pinned_composite_directories = {
        str(path.parent.relative_to(ROOT))
        for path, step in _steps()
        if (GITHUB / "actions") in path.parents and _external(str(step["uses"]))
    }
    uncovered = sorted(pinned_composite_directories - directories)
    assert not uncovered, "composite actions missing a dependabot entry:\n" + "\n".join(uncovered)


def test_a_commit_pin_says_what_a_ref_driven_action_should_install() -> None:
    """A ref-driven action loses its version when pinned to a commit.

    ``dtolnay/rust-toolchain`` chooses the toolchain from the ``@ref`` it was
    called with, so ``@<sha>`` no longer says which one to install. The step has
    to pass it as an input; otherwise the job silently falls back to the
    action's default — or fails where that default is empty.
    """
    missing = []
    for path, step in _steps():
        target = str(step["uses"])
        repo, _, ref = target.partition("@")
        if repo not in REF_DRIVEN_ACTIONS or not COMMIT_SHA.match(ref):
            continue
        inputs = step.get("with") or {}
        if not inputs.get("toolchain"):
            missing.append(f"{path.relative_to(ROOT)}: {target} passes no toolchain input")
    assert not missing, "ref-driven action pinned without its version:\n" + "\n".join(missing)
