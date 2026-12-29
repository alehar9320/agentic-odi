"""The AI merge trust labeler, pinned so a silent gate failure cannot ship.

Each gate is AND-gated: any single failure must remove the label.
"""

from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

from pr_ai_merge import (  # noqa: E402
    LABEL,
    MANAGED_LABELS,
    _size_label,
    compute_ai_merge_label,
    evaluate_ai_merge_trust,
)

PROTECTED = """# Critical paths that must never be deleted on main.
.github/workflows/pages.yml
.github/workflows/ci.yml
"""


def base_facts(**overrides):
    facts = {
        "author": {"login": "alehar9320", "type": "User"},
        "branch": "fix/a-small-typo",
        "commits": [],
        "body": "",
        "files": [],
        "labels": [],
        "state": "open",
        "draft": False,
        "base": {"ref": "main"},
    }
    facts.update(overrides)
    return facts


def labelled(*labels):
    return base_facts(labels=list(labels))


# ---------------------------------------------------------------------------
# Gate 1 — low disruption ("safe to merge")
# ---------------------------------------------------------------------------


def test_requires_safe_to_merge():
    facts = labelled("ready-for-merge", "size/XS")
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_safe_to_merge_satisfies_gate_one():
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    assert compute_ai_merge_label(facts, PROTECTED) == {LABEL}


# ---------------------------------------------------------------------------
# Gate 2 — CI green, no conflicts ("ready-for-merge")
# ---------------------------------------------------------------------------


def test_requires_ready_for_merge():
    facts = labelled("safe to merge", "size/XS")
    assert compute_ai_merge_label(facts, PROTECTED) == set()


# ---------------------------------------------------------------------------
# Gate 3 — small enough (size/XS or size/S)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "additions,deletions,expected",
    [
        (0, 0, {LABEL}),  # size/XS
        (49, 0, {LABEL}),  # size/XS
        (50, 0, {LABEL}),  # size/S
        (249, 0, {LABEL}),  # size/S
        (250, 0, set()),  # size/M — too large
        (799, 0, set()),  # size/M — too large
        (2000, 0, set()),  # size/XL — too large
    ],
)
def test_size_boundaries(additions, deletions, expected):
    facts = base_facts(
        files=[{"filename": "a.py", "additions": additions, "deletions": deletions}],
        labels=["safe to merge", "ready-for-merge"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == expected


def test_size_label_is_xs_or_s():
    assert _size_label([{"additions": 10, "deletions": 0}]) == "size/XS"
    assert _size_label([{"additions": 249, "deletions": 0}]) == "size/S"
    assert _size_label([{"additions": 250, "deletions": 0}]) == "size/M"


# ---------------------------------------------------------------------------
# Gate 4 — clean telemetry
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "telemetry",
    [
        ["breaking change"],
        ["needs deep dive"],
        ["telemetry invalid"],
        ["breaking change", "needs deep dive"],
    ],
)
def test_disqualifying_telemetry_removes_label(telemetry):
    facts = labelled("safe to merge", "ready-for-merge", "size/XS", *telemetry)
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_no_telemetry_keeps_label():
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    assert compute_ai_merge_label(facts, PROTECTED) == {LABEL}


# ---------------------------------------------------------------------------
# Gate 5 — non-sensitive areas
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "area",
    ["area/ci", "area/infra", "area/release"],
)
def test_sensitive_area_removes_label(area):
    facts = labelled("safe to merge", "ready-for-merge", "size/XS", area)
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_dependency_change_removes_label():
    facts = base_facts(
        files=[{"filename": "pyproject.toml", "additions": 1, "deletions": 0}],
        labels=["safe to merge", "ready-for-merge", "size/XS", "dependencies"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_touches_ci_workflow_removes_label():
    facts = base_facts(
        files=[{"filename": ".github/workflows/ci.yml", "additions": 1, "deletions": 0}],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_touches_ci_dir_removes_label():
    facts = base_facts(
        files=[{"filename": ".ci/protected-files.txt", "additions": 1, "deletions": 0}],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_deleted_protected_file_removes_label():
    facts = base_facts(
        files=[
            {
                "filename": ".github/workflows/pages.yml",
                "additions": 0,
                "deletions": 10,
                "status": "removed",
            }
        ],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_modified_protected_file_is_not_deleted():
    """Editing a protected file is still flagged by the area gate, but a pure
    modification is not treated as a deletion. The area gate above covers it."""
    facts = base_facts(
        files=[
            {
                "filename": ".github/workflows/ci.yml",
                "additions": 1,
                "deletions": 0,
                "status": "modified",
            }
        ],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_renaming_a_protected_file_away_removes_label():
    """A rename is deletion-equivalent for the protected file it moves."""
    facts = base_facts(
        files=[
            {
                "filename": "scripts/x.py",
                "previous_filename": ".github/workflows/pages.yml",
                "status": "renamed",
                "additions": 0,
                "deletions": 0,
            }
        ],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_renaming_onto_a_protected_path_removes_label():
    facts = base_facts(
        files=[
            {
                "filename": ".github/workflows/ci.yml",
                "previous_filename": "scripts/y.py",
                "status": "renamed",
                "additions": 0,
                "deletions": 0,
            }
        ],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_renaming_a_workflow_away_removes_label_via_previous_path():
    facts = base_facts(
        files=[
            {
                "filename": "scripts/x.py",
                "previous_filename": ".github/workflows/other.yml",
                "status": "renamed",
                "additions": 0,
                "deletions": 0,
            }
        ],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_direct_infra_path_removes_label_without_area_label():
    facts = base_facts(
        files=[{"filename": "infra/cloudflare/worker.ts", "additions": 1, "deletions": 0}],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


@pytest.mark.parametrize(
    "filename",
    ["./.github/workflows/ci.yml", ".github\\workflows\\ci.yml"],
)
def test_path_variants_of_a_workflow_remove_label(filename):
    facts = base_facts(
        files=[{"filename": filename, "additions": 1, "deletions": 0}],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_renaming_a_dependency_manifest_away_removes_label():
    facts = base_facts(
        files=[
            {
                "filename": "notes.txt",
                "previous_filename": "pyproject.toml",
                "status": "renamed",
                "additions": 0,
                "deletions": 0,
            }
        ],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_an_ordinary_rename_keeps_the_label():
    facts = base_facts(
        files=[
            {
                "filename": "scripts/b.py",
                "previous_filename": "scripts/a.py",
                "status": "renamed",
                "additions": 1,
                "deletions": 0,
            }
        ],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == {LABEL}


def test_paginated_files_payload_does_not_bypass_size_sensitive_or_protected_gates():
    """The workflow feeds ``gh --paginate --slurp`` output: nested pages.

    Page 1 alone trips size, sensitive-prefix, and dependency gates; the
    protected deletion sits on page 2. Flattened or not, no label may result.
    """
    facts = base_facts(
        files=[
            [
                {
                    "filename": ".github/workflows/ci.yml",
                    "status": "modified",
                    "additions": 9000,
                    "deletions": 0,
                },
                {
                    "filename": "pyproject.toml",
                    "status": "modified",
                    "additions": 5,
                    "deletions": 5,
                },
            ],
            [
                {
                    "filename": ".github/workflows/pages.yml",
                    "status": "removed",
                    "additions": 0,
                    "deletions": 10,
                }
            ],
        ],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_paginated_clean_small_files_still_earn_the_label():
    """Flattening must not over-refuse: a clean nested payload still passes."""
    facts = base_facts(
        files=[[{"filename": "README.md", "status": "modified", "additions": 3, "deletions": 1}]],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == {LABEL}


def test_paginated_over_100_files_evaluates_all_pages():
    """A PR with >100 changed files spans pages and must evaluate every page."""
    clean_page_1 = [
        {"filename": f"docs/page1-{i}.md", "status": "modified", "additions": 1, "deletions": 0}
        for i in range(100)
    ]
    clean_page_2 = [
        {"filename": f"docs/page2-{i}.md", "status": "modified", "additions": 1, "deletions": 0}
        for i in range(50)
    ]
    # 150 lines across 150 files -> size/S -> allowed when every file is safe.
    small_over_100 = base_facts(
        files=[clean_page_1, clean_page_2],
        labels=["safe to merge", "ready-for-merge", "size/S"],
    )
    assert compute_ai_merge_label(small_over_100, PROTECTED) == {LABEL}

    # Crossing 250 lines on page 2 trips size/M and removes the label.
    larger_page_2 = [
        {"filename": f"docs/page2-{i}.md", "status": "modified", "additions": 3, "deletions": 0}
        for i in range(50)
    ]
    too_large_over_100 = base_facts(
        files=[clean_page_1, larger_page_2],
        labels=["safe to merge", "ready-for-merge", "size/M"],
    )
    assert compute_ai_merge_label(too_large_over_100, PROTECTED) == set()

    # Sensitive file on page 2 after 100 clean files on page 1 removes the label.
    sensitive_page_2 = [
        *clean_page_2,
        {
            "filename": ".github/workflows/ci.yml",
            "status": "modified",
            "additions": 1,
            "deletions": 0,
        },
    ]
    sensitive_over_100 = base_facts(
        files=[clean_page_1, sensitive_page_2],
        labels=["safe to merge", "ready-for-merge", "size/S"],
    )
    assert compute_ai_merge_label(sensitive_over_100, PROTECTED) == set()


@pytest.mark.parametrize("empty_files", [[], [[]], [[], []]])
def test_empty_paginated_files_keep_the_label(empty_files):
    facts = base_facts(
        files=empty_files,
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == {LABEL}


def test_null_previous_filename_is_tolerated():
    facts = base_facts(
        files=[
            [
                {
                    "filename": "README.md",
                    "previous_filename": None,
                    "status": "modified",
                    "additions": 1,
                    "deletions": 0,
                }
            ]
        ],
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == {LABEL}


@pytest.mark.parametrize(
    "bad_files",
    [
        None,
        "not-a-list",
        123,
        {"message": "Not Found"},
        [["not-a-dict"]],
        ["not-a-dict"],
        [[{"filename": "README.md", "additions": 1, "deletions": 0}], {"message": "timeout"}],
        [[{"filename": "README.md", "additions": 1, "deletions": 0}], "oops"],
        [[{"filename": 123, "additions": 1, "deletions": 0}]],
        [[{"filename": "README.md", "previous_filename": 123, "additions": 1, "deletions": 0}]],
        [[{"filename": "README.md", "additions": "many", "deletions": 0}]],
        [[{"filename": "README.md", "additions": -10, "deletions": 0}]],
        [[{"filename": "README.md", "additions": True, "deletions": 0}]],
    ],
)
def test_malformed_files_payload_fails_closed(bad_files):
    facts = base_facts(
        files=bad_files,
        labels=["safe to merge", "ready-for-merge", "size/XS"],
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_missing_files_key_fails_closed():
    facts = base_facts(labels=["safe to merge", "ready-for-merge", "size/XS"])
    del facts["files"]
    assert compute_ai_merge_label(facts, PROTECTED) == set()


@pytest.mark.parametrize("bad_labels", ["safe to merge", [{"name": "safe to merge"}], 123])
def test_malformed_labels_fail_closed(bad_labels):
    facts = base_facts(
        files=[{"filename": "README.md", "additions": 1, "deletions": 0}],
        labels=bad_labels,
    )
    assert compute_ai_merge_label(facts, PROTECTED) == set()


# ---------------------------------------------------------------------------
# Gate 6 — hygiene
# ---------------------------------------------------------------------------


def test_closed_pr_removes_label():
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    facts["state"] = "closed"
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_draft_pr_removes_label():
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    facts["draft"] = True
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_pr_not_targeting_main_removes_label():
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    facts["base"] = {"ref": "feature/x"}
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_pr_not_targeting_main_removes_label_string_base():
    """The workflow passes ``base`` as a plain string (``baseRefName``)."""
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    facts["base"] = "feature/x"
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_pr_targeting_main_with_string_base_applies_label():
    """``base`` as the string ``"main"`` must be accepted."""
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    facts["base"] = "main"
    facts["files"] = [{"filename": "README.md", "additions": 3, "deletions": 1}]
    assert compute_ai_merge_label(facts, PROTECTED) == {LABEL}


def test_missing_state_is_fail_closed():
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    del facts["state"]
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_missing_base_is_fail_closed():
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    del facts["base"]
    assert compute_ai_merge_label(facts, PROTECTED) == set()


def test_uppercase_open_state_is_accepted():
    """gh pr view returns uppercase ``OPEN``; it must be normalized."""
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    facts["state"] = "OPEN"
    facts["files"] = [{"filename": "README.md", "additions": 3, "deletions": 1}]
    assert compute_ai_merge_label(facts, PROTECTED) == {LABEL}


# ---------------------------------------------------------------------------
# All gates pass
# ---------------------------------------------------------------------------


def test_all_gates_pass_applies_label():
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    facts["files"] = [{"filename": "README.md", "additions": 3, "deletions": 1}]
    assert compute_ai_merge_label(facts, PROTECTED) == {LABEL}


# ---------------------------------------------------------------------------
# Tolerances
# ---------------------------------------------------------------------------


def test_missing_keys_are_fail_closed_not_errors():
    """Absent hygiene facts remove the label; they do not raise."""
    assert compute_ai_merge_label({}, PROTECTED) == set()
    assert compute_ai_merge_label({"state": "open"}, PROTECTED) == set()


def test_managed_label_owns_only_ai_merge_safe():
    assert MANAGED_LABELS == frozenset({LABEL})


def test_the_cli_prints_nothing_when_no_gate_passes():
    script = Path(__file__).resolve().parents[2] / "scripts" / "pr_ai_merge.py"
    result = subprocess.run(
        [sys.executable, str(script)],
        input=json.dumps(labelled("size/XS")),
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout == ""


def test_the_cli_prints_the_label_when_all_gates_pass():
    script = Path(__file__).resolve().parents[2] / "scripts" / "pr_ai_merge.py"
    facts = labelled("safe to merge", "ready-for-merge", "size/XS")
    facts["files"] = [{"filename": "README.md", "additions": 3, "deletions": 1}]
    result = subprocess.run(
        [sys.executable, str(script)],
        input=json.dumps(facts),
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == LABEL


def test_the_cli_fails_loudly_on_unreadable_input():
    script = Path(__file__).resolve().parents[2] / "scripts" / "pr_ai_merge.py"
    result = subprocess.run(
        [sys.executable, str(script)],
        input="not json",
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 1
    assert "could not read" in result.stderr


@pytest.mark.parametrize("payload", ["[]", "null", '"string"'])
def test_the_cli_fails_loudly_on_non_object_json(payload):
    script = Path(__file__).resolve().parents[2] / "scripts" / "pr_ai_merge.py"
    result = subprocess.run(
        [sys.executable, str(script)],
        input=payload,
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 1
    assert "expected a JSON object" in result.stderr


def test_managed_cli_prints_only_ai_merge_safe():
    script = Path(__file__).resolve().parents[2] / "scripts" / "pr_ai_merge.py"
    result = subprocess.run(
        [sys.executable, str(script), "--managed"],
        capture_output=True,
        text=True,
        check=False,
    )
    assert result.returncode == 0, result.stderr
    assert result.stdout.strip() == LABEL


def test_evaluate_trust_allows_omitting_ready_label_when_computed():
    facts = base_facts(
        labels=["safe to merge"],
        files=[{"filename": "src/a.py", "additions": 10, "deletions": 2}],
    )
    trusted, reasons = evaluate_ai_merge_trust(facts, PROTECTED, require_ready_label=False)
    assert trusted is True
    assert reasons == ()


def test_evaluate_trust_fails_closed_when_files_missing():
    facts = base_facts(labels=["safe to merge", "ready-for-merge"], files=None)
    trusted, reasons = evaluate_ai_merge_trust(facts, PROTECTED, require_ready_label=True)
    assert trusted is False
    assert any("files" in reason for reason in reasons)


def test_evaluate_trust_reports_reasons_for_large_and_sensitive_pr():
    facts = base_facts(
        labels=[],
        files=[{"filename": ".github/workflows/ci.yml", "additions": 300, "deletions": 0}],
    )
    trusted, reasons = evaluate_ai_merge_trust(facts, PROTECTED, require_ready_label=False)
    assert trusted is False
    joined = " | ".join(reasons)
    assert "safe to merge" in joined
    assert "size" in joined
    assert "sensitive" in joined
