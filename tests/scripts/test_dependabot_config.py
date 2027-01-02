"""Dependabot must not re-open a TypeScript major the Studio cannot install.

A TypeScript major bump fails ``npm ci`` with ERESOLVE before any job runs:
``openapi-typescript@7`` peers on ``typescript ^5.x`` and
``@typescript-eslint@8`` on ``typescript >=4.8.4 <6.1.0``. The ``ignore`` rule
in ``.github/dependabot.yml`` stops Dependabot proposing that bump again.

These tests pin both halves of that decision: the rule stays in the npm entry
for the Studio, and the peer ranges it rests on still reject a major. When the
peers widen, the premise test fails and names the rule to delete, so the guard
is retired on purpose instead of lingering as stale policy.
"""

from __future__ import annotations

import json
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]
DEPENDABOT = ROOT / ".github" / "dependabot.yml"
STUDIO_LOCK = ROOT / "apps" / "studio" / "package-lock.json"
STUDIO_DIRECTORY = "/apps/studio"
TYPESCRIPT_MAJOR = "version-update:semver-major"


def _studio_npm_updates() -> dict:
    config = yaml.safe_load(DEPENDABOT.read_text())
    for entry in config["updates"]:
        if entry.get("package-ecosystem") == "npm" and entry.get("directory") == STUDIO_DIRECTORY:
            return entry
    raise AssertionError(f"no npm update entry for {STUDIO_DIRECTORY} in {DEPENDABOT}")


def _typescript_ignore_rules(entry: dict) -> list[dict]:
    return [rule for rule in entry.get("ignore", []) if rule.get("dependency-name") == "typescript"]


def _locked_peer_range(package: str) -> str:
    lock = json.loads(STUDIO_LOCK.read_text())
    locked = lock["packages"].get(f"node_modules/{package}")
    if locked is None:
        raise AssertionError(f"{package} is not in {STUDIO_LOCK}")
    peers = locked.get("peerDependencies", {})
    if "typescript" not in peers:
        raise AssertionError(f"{package}@{locked.get('version')} no longer peers on typescript")
    return peers["typescript"]


def test_the_studio_npm_entry_ignores_typescript_majors() -> None:
    rules = _typescript_ignore_rules(_studio_npm_updates())
    assert rules, f"{STUDIO_DIRECTORY} npm updates must ignore typescript majors"
    assert any(TYPESCRIPT_MAJOR in rule.get("update-types", []) for rule in rules), (
        "the typescript ignore rule must cover semver-major, or Dependabot "
        "re-opens the uninstallable TypeScript 7 pull request"
    )


def test_the_peer_ranges_justifying_the_ignore_still_reject_a_major() -> None:
    openapi_typescript = _locked_peer_range("openapi-typescript")
    typescript_eslint = _locked_peer_range("@typescript-eslint/eslint-plugin")

    narrowed = openapi_typescript.startswith("^5") or "<6" in typescript_eslint.replace(" ", "")
    assert narrowed, (
        "the peers now accept a TypeScript major "
        f"(openapi-typescript: {openapi_typescript}, "
        f"@typescript-eslint: {typescript_eslint}); remove the typescript "
        "ignore rule from .github/dependabot.yml instead of leaving stale policy"
    )
