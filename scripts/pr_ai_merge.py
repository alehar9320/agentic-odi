"""Compute whether a pull request carries the ``ai-merge-safe`` trust label.

The label marks a pull request as safe enough for an AI agent to merge without
human review. It is purely AND-gated: every condition below must hold, and any
failure removes the label.

Gates
-----
1. Low disruption      — the PR carries ``safe to merge`` (risk score <= 20).
2. CI green, no conflict — the PR carries ``ready-for-merge``.
3. Small enough        — size is ``size/XS`` or ``size/S`` (< 250 lines).
4. Clean telemetry     — none of ``breaking change``, ``needs deep dive``,
                         ``telemetry invalid``.
5. Non-sensitive areas — the diff touches no CI/infra/release path, no protected
                         file (``.ci/protected-files.txt``) is deleted, and it
                         is not a dependency change.
6. Hygiene             — open pull request, targets ``main``, not a draft.

Every function here is pure: give it facts about a pull request, get the label
back (or an empty set). The workflow gathers the facts with ``gh``; this module
never touches the network, so its behaviour can be pinned by tests.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from pr_labels import _pages, is_dependency_change, size_label

LABEL = "ai-merge-safe"

# Area labels whose changes are too sensitive for an unattended AI merge.
SENSITIVE_AREAS = frozenset({"area/ci", "area/infra", "area/release"})

# File prefixes that are always off-limits for AI merge, regardless of area.
# Grounded in pr_labels' area roots: ".github/" is area/ci, "infra/" is
# area/infra. scripts/ and packaging/ (area/release) stay label-gated:
# scripts/ is the primary contribution tree, so path-blocking it would
# nullify this label's purpose.
SENSITIVE_PREFIXES = (".github/", ".ci/", "infra/")

# Telemetry labels that disqualify a PR from AI merge.
DISQUALIFYING_TELEMETRY = frozenset({"breaking change", "needs deep dive", "telemetry invalid"})

# Risk / merge-state labels the PR must carry.
REQUIRED_LABELS = frozenset({"safe to merge", "ready-for-merge"})

# Sizes small enough for an AI agent to merge without a human re-reading the diff.
MERGE_SAFE_SIZES = frozenset({"size/XS", "size/S"})

# The only label this system may add or remove. It deliberately excludes the
# risk tiers and the merge-state labels: those are produced by the pr-risk and
# label-merge-conflicts workflows, and removing them here would fight those jobs.
MANAGED_LABELS: frozenset[str] = frozenset({LABEL})


def _normalize_path(path) -> str:
    """Canonical repo-relative form: forward slashes, no leading ``./`` or ``/``.

    A leading ``./`` must not dodge prefix gates (``./.github/...``), and
    Windows separators must not dodge them either.
    """
    normalized = (path or "").replace("\\", "/").lstrip("/")
    while normalized.startswith("./"):
        normalized = normalized[2:]
    return normalized


def _paths(filenames):
    return [_normalize_path(f) for f in filenames or []]


def _is_removed(entry) -> bool:
    """A file the pull request deletes (GitHub files API reports ``removed``)."""
    return (entry.get("status") or "").lower() == "removed"


def _removes_or_renames(entry) -> bool:
    """True for deletions and renames -- both removal shapes.

    A rename away from a protected path deletes it just as surely as a
    removal, and a rename onto a protected path displaces it.
    """
    return (entry.get("status") or "").lower() in {"removed", "renamed"}


def _load_protected_files() -> str:
    """Read ``.ci/protected-files.txt`` from the repository root.

    The script lives in ``scripts/``, so the repository root is its parent
    directory and the file is found regardless of the working directory.
    """
    candidate = Path(__file__).resolve().parents[1] / ".ci" / "protected-files.txt"
    if candidate.is_file():
        return candidate.read_text(encoding="utf-8")
    return ""


def _deleted_protected_file(files, protected_text) -> bool:
    """True when a protected file is removed or renamed by this pull request.

    Both ends of a rename count: renaming a protected file away deletes it,
    and renaming another file onto its path displaces it.
    """
    protected = {
        _normalize_path(line.strip())
        for line in protected_text.splitlines()
        if line.strip() and not line.startswith("#")
    }
    for entry in files or []:
        if not isinstance(entry, dict) or not _removes_or_renames(entry):
            continue
        for key in ("filename", "previous_filename"):
            if _normalize_path(entry.get(key, "")) in protected:
                return True
    return False


def _touches_sensitive_area(filenames, labels) -> bool:
    """True when the diff reaches CI, infra, release, or a protected path."""
    if labels & SENSITIVE_AREAS:
        return True
    for path in _paths(filenames):
        if path.startswith(SENSITIVE_PREFIXES):
            return True
    return False


def _size_label(files) -> str:
    additions = sum(int(e.get("additions") or 0) for e in files if isinstance(e, dict))
    deletions = sum(int(e.get("deletions") or 0) for e in files if isinstance(e, dict))
    return size_label(additions, deletions)


def _base_branch(facts) -> str | None:
    """Resolve the branch the PR targets.

    ``base`` may arrive as a dict (``{"ref": "main"}``) from test fixtures or
    as a plain string (``"main"``) from ``gh pr view --json baseRefName`` in
    the workflow. Both shapes must be accepted, otherwise the "targets main"
    gate silently passes for every PR.
    """
    base = facts.get("base")
    if isinstance(base, dict):
        return base.get("ref")
    if isinstance(base, str):
        return base
    return facts.get("base_ref")


def evaluate_ai_merge_trust(
    facts: dict,
    protected_files_text: str | None = None,
    *,
    require_ready_label: bool = True,
) -> tuple[bool, tuple[str, ...]]:
    """Evaluate all AI-merge trust gates, returning ``(trusted, reasons)``.

    Fails closed when ``facts``, ``files``, or ``labels`` are missing or
    malformed. When ``require_ready_label=False``, Gate 2 (``ready-for-merge``)
    is skipped so the autopilot can pair trust evaluation with computed
    readiness.
    """
    if not isinstance(facts, dict):
        return False, ("pull request facts must be a JSON object",)

    if protected_files_text is None:
        protected_files_text = _load_protected_files()

    reasons: list[str] = []
    # The workflow feeds `gh --paginate --slurp` output: nested pages
    # ([[...], [...]]), possibly a single flat page. Flatten exactly as
    # pr-risk does via pr_labels._pages, or every entry is filtered out as
    # a non-dict and the size/sensitive/protected gates pass vacuously.
    # Missing, non-list, mixed, or non-dict file entries fail closed so a
    # malformed payload can never skip the size/sensitive/protected gates.
    raw_files = facts.get("files")
    if not isinstance(raw_files, list):
        return False, ("changed files are unavailable",)
    files = _pages(raw_files)
    if any(not isinstance(entry, dict) for entry in files):
        return False, ("changed files payload is malformed",)

    filenames: list[str] = []
    previous_filenames: list[str] = []
    for entry in files:
        filename = entry.get("filename")
        if filename is None:
            filename = ""
        elif not isinstance(filename, str):
            return False, ("changed files payload is malformed",)
        previous_filename = entry.get("previous_filename")
        if previous_filename is None:
            previous_filename = ""
        elif not isinstance(previous_filename, str):
            return False, ("changed files payload is malformed",)
        for count_key in ("additions", "deletions"):
            raw_count = entry.get(count_key)
            if raw_count is not None and (
                isinstance(raw_count, bool) or not isinstance(raw_count, int) or raw_count < 0
            ):
                return False, ("changed files payload is malformed",)
        filenames.append(filename)
        previous_filenames.append(previous_filename)

    # Previous (rename-source) paths participate in path-based gates:
    # renaming pyproject.toml or a workflow away must not dodge them by
    # changing the current filename.
    all_filenames = filenames + previous_filenames

    raw_labels = facts.get("labels")
    if raw_labels is None:
        labels: set[str] = set()
    elif isinstance(raw_labels, (list, tuple, set, frozenset)) and all(
        isinstance(item, str) for item in raw_labels
    ):
        labels = set(raw_labels)
    else:
        return False, ("labels payload is malformed",)

    # Gate 6: hygiene — open, targets main, not a draft.
    if str(facts.get("state") or "").lower() != "open":
        reasons.append("pull request is not open")
    if facts.get("draft") is True:
        reasons.append("pull request is a draft")
    base = _base_branch(facts)
    if base is None or base != "main":
        reasons.append(f"pull request targets {base or 'an unknown branch'}, not main")

    # Gate 1: low disruption.
    if "safe to merge" not in labels:
        reasons.append("missing 'safe to merge' label")
    # Gate 2: CI green, no merge conflicts.
    if require_ready_label and "ready-for-merge" not in labels:
        reasons.append("missing 'ready-for-merge' label")
    # Gate 3: small enough.
    size = _size_label(files)
    if size not in MERGE_SAFE_SIZES:
        reasons.append(f"size {size} exceeds XS/S limit")
    # Gate 4: clean telemetry.
    bad_telemetry = sorted(labels & DISQUALIFYING_TELEMETRY)
    if bad_telemetry:
        reasons.append("disqualifying telemetry: " + ", ".join(bad_telemetry))
    # Gate 5: non-sensitive areas.
    if is_dependency_change(all_filenames):
        reasons.append("touches dependency manifest")
    if _touches_sensitive_area(all_filenames, labels):
        reasons.append("touches sensitive area or path")
    if _deleted_protected_file(files, protected_files_text):
        reasons.append("deletes a protected file")

    return (not reasons), tuple(reasons)


def compute_ai_merge_label(facts: dict, protected_files_text: str | None = None) -> set[str]:
    """Return ``{ai-merge-safe}`` iff every gate passes, else ``set()``."""
    trusted, _ = evaluate_ai_merge_trust(facts, protected_files_text, require_ready_label=True)
    return {LABEL} if trusted else set()


def main(argv: list[str] | None = None) -> int:
    """Print the label for the workflow, or ``--managed`` to list owned labels."""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--managed",
        action="store_true",
        help="print every label this system may add or remove, then exit",
    )
    parser.add_argument(
        "--facts",
        metavar="PATH",
        help=(
            "read a JSON object of pull request facts and print the computed "
            "label (or nothing when no gate fails)"
        ),
    )
    args = parser.parse_args(argv)

    if args.managed:
        print(LABEL)
        return 0

    if args.facts:
        try:
            with open(args.facts, encoding="utf-8") as handle:
                facts = json.load(handle)
        except (json.JSONDecodeError, OSError) as error:
            print(f"could not read pull request facts: {error}", file=sys.stderr)
            return 1
    else:
        try:
            facts = json.load(sys.stdin)
        except json.JSONDecodeError as error:
            print(f"could not read pull request facts: {error}", file=sys.stderr)
            return 1

    if not isinstance(facts, dict):
        print("could not read pull request facts: expected a JSON object", file=sys.stderr)
        return 1

    result = compute_ai_merge_label(facts)
    for label in sorted(result):
        print(label)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
