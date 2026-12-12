"""Tests for the decoupled factory Next 3 Actions queue generator."""

from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))

from factory_queue import SCHEMA_VERSION, build_factory_queue, compute_velocity

NOW = datetime(2026, 12, 6, 12, 0, tzinfo=timezone.utc)


def _pr(
    number: int,
    *,
    is_draft: bool = False,
    merge_state: str = "CLEAN",
    labels: list[str] | None = None,
    files: list[str] | None = None,
    ci_conclusion: str = "SUCCESS",
    age_days: int = 1,
    body: str = "",
) -> dict:
    updated = (NOW - timedelta(days=age_days)).isoformat()
    return {
        "number": number,
        "title": f"PR #{number}",
        "createdAt": updated,
        "updatedAt": updated,
        "isDraft": is_draft,
        "mergeable": "MERGEABLE",
        "mergeStateStatus": merge_state,
        "baseRefName": "main",
        "headRefName": f"openhands/{number}-fix",
        "body": body,
        "files": [{"path": p} for p in (files or [f"src/f{number}.py"])],
        "labels": [
            {"name": name}
            for name in (labels or ["ready for human review", "size/S", "safe to merge"])
        ],
        "statusCheckRollup": [{"conclusion": ci_conclusion, "status": "COMPLETED"}],
        "author": {"login": "openhands-ai"},
    }


def test_top_3_excludes_drafts_dirty_and_failing_ci() -> None:
    prs = [
        _pr(1, is_draft=True),
        _pr(2, merge_state="DIRTY"),
        _pr(3, merge_state="UNKNOWN"),
        _pr(4, ci_conclusion="FAILURE"),
        _pr(5),
    ]
    result = build_factory_queue(raw_open_prs=prs, merged_numbers=frozenset(), now=NOW)
    assert result["schema_version"] == SCHEMA_VERSION
    assert [item["number"] for item in result["top_3"]] == [5]
    assert result["more"] == []


def test_disjoint_files_outrank_overlapping_files() -> None:
    prs = [
        _pr(10, files=["shared.py", "other.py"], labels=["ready for human review", "size/S"]),
        _pr(11, files=["shared.py", "other.py"], labels=["ready for human review", "size/S"]),
        _pr(12, files=["isolated.py"], labels=["ready for human review", "size/S"]),
    ]
    result = build_factory_queue(raw_open_prs=prs, merged_numbers=frozenset(), now=NOW)
    assert result["top_3"][0]["number"] == 12
    assert result["top_3"][0]["overlap_count"] == 0


def test_medium_and_high_risk_prs_surface_with_deep_dive_flag() -> None:
    prs = [
        _pr(20, labels=["needs a look", "size/M"]),
        _pr(21, labels=["danger zone", "size/L"]),
    ]
    result = build_factory_queue(raw_open_prs=prs, merged_numbers=frozenset(), now=NOW)
    by_num = {item["number"]: item for item in result["top_3"]}
    assert 20 in by_num
    assert 21 in by_num
    assert by_num[21]["deep_dive"] is True
    assert by_num[20]["deep_dive"] is False


def test_stale_claim_surfaces_when_over_24h_with_no_open_pr() -> None:
    issues = [
        {
            "number": 900,
            "title": "Stale issue",
            "updatedAt": (NOW - timedelta(hours=30)).isoformat(),
        },
        {
            "number": 901,
            "title": "Fresh issue",
            "updatedAt": (NOW - timedelta(hours=2)).isoformat(),
        },
    ]
    result = build_factory_queue(
        raw_open_prs=[],
        merged_numbers=frozenset(),
        in_progress_issues=issues,
        now=NOW,
    )
    assert [item["number"] for item in result["top_3"]] == [900]
    assert result["top_3"][0]["action_type"] == "stale_claim"


def test_velocity_reports_none_when_cost_unreported() -> None:
    merged = [
        {
            "number": 50,
            "createdAt": (NOW - timedelta(hours=4)).isoformat(),
            "mergedAt": (NOW - timedelta(hours=1)).isoformat(),
            "headRefName": "openhands/50-fix",
            "author": {"login": "openhands-ai"},
            "body": '<!-- AGENT_METADATA {"has_breaking_changes": false, "agent_confidence": "high"} -->',
        }
    ]
    result = build_factory_queue(
        raw_open_prs=[],
        merged_numbers=frozenset({50}),
        merged_prs=merged,
        now=NOW,
    )
    v7 = result["velocity"]["7d"]
    assert v7["prs_merged"] == 1
    assert v7["median_hours_to_merge"] == 3.0
    assert v7["reported_cost_usd"] is None


def _merged_pr(author: dict) -> dict:
    return {
        "number": 77,
        "createdAt": (NOW - timedelta(hours=12)).isoformat(),
        "mergedAt": (NOW - timedelta(hours=3)).isoformat(),
        "headRefName": "feat/human-work",
        "author": author,
        "body": "",
    }


def test_velocity_counts_a_bot_typed_author_as_agent() -> None:
    # The login carries no agent token and the branch is human-shaped; only
    # author.type identifies this bot. Hardcoding "User" counted it human.
    result = compute_velocity([_merged_pr({"login": "github-actions", "type": "Bot"})], NOW)

    assert result["7d"]["by_vendor"] == {"🤖 agent": 1}


def test_velocity_without_author_type_still_detects_bot_login() -> None:
    result = compute_velocity([_merged_pr({"login": "dependabot[bot]"})], NOW)

    assert result["7d"]["by_vendor"] == {"🤖 agent": 1}


def test_velocity_counts_a_user_typed_author_as_human() -> None:
    result = compute_velocity([_merged_pr({"login": "somehuman", "type": "User"})], NOW)

    assert result["7d"]["by_vendor"] == {"👤 human": 1}


def test_open_pr_ranking_uses_the_payload_author_type() -> None:
    pr = _pr(31)
    pr["author"] = {"login": "somehuman", "type": "Bot"}
    pr["headRefName"] = "feat/human-work"
    result = build_factory_queue(raw_open_prs=[pr], merged_numbers=frozenset(), now=NOW)

    item = result["top_3"][0]
    assert item["number"] == 31
    assert item["vendor"] == "🤖 agent"


def test_fetch_live_open_prs_two_stage_enrichment(monkeypatch) -> None:
    import subprocess

    from factory_queue import _fetch_live_open_prs

    calls: list[list[str]] = []

    def fake_run(cmd, capture_output=True, text=True, check=False):
        calls.append(cmd)
        if cmd[1:3] == ["pr", "list"]:
            payload = [
                {
                    "number": 1,
                    "isDraft": True,
                    "mergeStateStatus": "CLEAN",
                    "labels": [{"name": "ready for human review"}],
                },
                {
                    "number": 2,
                    "isDraft": False,
                    "mergeStateStatus": "CLEAN",
                    "labels": [{"name": "ready for human review"}],
                },
                {
                    "number": 3,
                    "isDraft": False,
                    "mergeStateStatus": "DIRTY",
                    "labels": [{"name": "ready for human review"}],
                },
            ]
            return subprocess.CompletedProcess(cmd, 0, stdout=json.dumps(payload), stderr="")
        return subprocess.CompletedProcess(
            cmd,
            0,
            stdout='{"files": [{"path": "a.py"}], "statusCheckRollup": [{"conclusion": "SUCCESS"}]}',
            stderr="",
        )

    import json

    monkeypatch.setattr(subprocess, "run", fake_run)
    data = _fetch_live_open_prs("alehar9320/agentic-odi", limit=200, enrich_limit=20)
    assert len(data) == 3
    assert len(calls) == 2  # 1 bulk list + 1 pr view for PR #2 only
    assert "statusCheckRollup" not in " ".join(calls[0])
    assert calls[1][1:4] == ["pr", "view", "2"]
    assert data[1]["files"] == [{"path": "a.py"}]
