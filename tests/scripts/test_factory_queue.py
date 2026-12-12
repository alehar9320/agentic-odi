"""Tests for the decoupled factory Next 3 Actions queue generator."""

from __future__ import annotations

import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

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


def _cost_pr(token: str) -> dict:
    return {
        "number": 88,
        "createdAt": (NOW - timedelta(hours=3)).isoformat(),
        "mergedAt": (NOW - timedelta(hours=1)).isoformat(),
        "headRefName": "feat/x",
        "author": {"login": "someone", "type": "User"},
        "body": f'<!-- AGENT_METADATA {{"cost_usd": {token}}} -->',
    }


@pytest.mark.parametrize("token", ["true", "-50", "NaN", "Infinity"])
def test_velocity_ignores_invalid_reported_costs(token: str) -> None:
    result = compute_velocity([_cost_pr(token)], NOW)

    assert result["7d"]["reported_cost_usd"] is None


@pytest.mark.parametrize("token,expected", [("12.5", 12.5), ("0", 0.0)])
def test_velocity_reports_valid_costs(token: str, expected: float) -> None:
    result = compute_velocity([_cost_pr(token)], NOW)

    assert result["7d"]["reported_cost_usd"] == expected


def _merged_at(number: int, *, created: datetime, merged: datetime) -> dict:
    return {
        "number": number,
        "createdAt": created.isoformat(),
        "mergedAt": merged.isoformat(),
        "headRefName": "feat/x",
        "author": {"login": "somehuman", "type": "User"},
        "body": "",
    }


def test_velocity_excludes_a_future_dated_merge_from_both_windows() -> None:
    past = _merged_at(1, created=NOW - timedelta(hours=13), merged=NOW - timedelta(hours=1))
    future = _merged_at(2, created=NOW - timedelta(days=1), merged=NOW + timedelta(days=2))

    result = compute_velocity([past, future], NOW)

    for window in ("7d", "30d"):
        assert result[window]["prs_merged"] == 1
        assert result[window]["median_hours_to_merge"] == 12.0
        assert sum(result[window]["by_vendor"].values()) == 1


def test_velocity_includes_a_merge_exactly_at_now() -> None:
    at_now = _merged_at(1, created=NOW - timedelta(hours=2), merged=NOW)

    result = compute_velocity([at_now], NOW)

    assert result["7d"]["prs_merged"] == 1
    assert result["7d"]["median_hours_to_merge"] == 2.0


def test_velocity_with_only_future_merges_reports_empty_windows() -> None:
    future = _merged_at(1, created=NOW - timedelta(days=3), merged=NOW + timedelta(hours=6))

    result = compute_velocity([future], NOW)

    for window in ("7d", "30d"):
        assert result[window]["prs_merged"] == 0
        assert result[window]["median_hours_to_merge"] is None
        assert result[window]["by_vendor"] == {}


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
