"""A segment's servability is a pure projection of its stored membership.

The profile is what the ``get_segment_profile`` tool returns, so its counts are
a contract a caller reads. These cases pin the honest empties the module
promises — zeroed keys, a ``None`` ratio when nothing is measured, a gap naming
every member that could not be resolved — and the band boundaries it borrows
from :func:`agentic_odi_core.evaluation.classify_opportunity`.
"""

from __future__ import annotations

import math

import pytest
from agentic_odi_core.models import Outcome, Segment
from agentic_odi_core.segment_profile import (
    TOP_LIMIT,
    SegmentProfile,
    build_segment_profile,
)


def _segment() -> Segment:
    return Segment(
        id="seg-1",
        name="Platform engineers, rotate secrets",
        people="Platform engineers",
        job_statement="Rotate a leaked secret without an outage",
        rationale="Two outcomes on the gather step.",
        confidence=0.75,
    )


def _outcome(outcome_id: str, score: float | None) -> Outcome:
    return Outcome(
        id=outcome_id,
        job_id="job-1",
        statement=f"Minimize the time it takes to finish {outcome_id}",
        opportunity_score=score,
    )


def _profile(members: list[Outcome], missing_ids: tuple[str, ...] = ()) -> SegmentProfile:
    return build_segment_profile(_segment(), members, missing_ids=missing_ids)


def test_an_empty_segment_reports_zeroed_keys_and_says_it_has_no_members() -> None:
    profile = _profile([])

    assert profile.segment_id == "seg-1"
    assert profile.segment_name == "Platform engineers, rotate secrets"
    assert profile.total_members == 0
    assert (profile.measured_count, profile.unscored_count, profile.missing_count) == (0, 0, 0)
    assert (
        profile.underserved_count,
        profile.appropriate_count,
        profile.overserved_count,
    ) == (0, 0, 0)
    assert profile.top_underserved == ()
    assert profile.top_overserved == ()
    assert profile.measured_ratio is None
    assert profile.gaps == ("This segment has no members.",)


def test_a_segment_with_no_scored_member_has_no_ratio_and_says_why() -> None:
    profile = _profile([_outcome("o-1", None), _outcome("o-2", None)])

    assert profile.total_members == 2
    assert profile.measured_count == 0
    assert profile.unscored_count == 2
    assert profile.measured_ratio is None
    assert profile.gaps == (
        "No member outcome is scored, so no servability can be read.",
        "2 member outcome(s) are unscored and are excluded above.",
    )


def test_band_counts_and_ratio_come_from_the_stored_membership() -> None:
    profile = _profile(
        [
            _outcome("o-under", 13.0),
            _outcome("o-appropriate", 10.0),
            _outcome("o-over", 7.0),
            _outcome("o-unscored", None),
        ]
    )

    assert profile.total_members == 4
    assert profile.measured_count == 3
    assert profile.unscored_count == 1
    assert (profile.underserved_count, profile.appropriate_count, profile.overserved_count) == (
        1,
        1,
        1,
    )
    assert profile.measured_ratio == pytest.approx(3 / 4)
    assert profile.gaps == ("1 member outcome(s) are unscored and are excluded above.",)


def test_a_missing_member_is_counted_in_the_total_and_named_in_the_gaps() -> None:
    profile = _profile([_outcome("o-1", 12.0)], missing_ids=("gone-b", "gone-a"))

    assert profile.total_members == 3
    assert profile.missing_count == 2
    assert profile.measured_count == 1
    assert profile.measured_ratio == pytest.approx(1 / 3)
    assert profile.gaps == ("2 stored member(s) no longer resolve: gone-a, gone-b.",)


def test_top_lists_are_ranked_by_score() -> None:
    profile = _profile(
        [
            _outcome("u-12", 12.0),
            _outcome("u-20", 20.0),
            _outcome("u-15", 15.0),
            _outcome("o-9", 9.0),
            _outcome("o-1", 1.0),
            _outcome("o-5", 5.0),
        ]
    )

    assert [entry.outcome_id for entry in profile.top_underserved] == ["u-20", "u-15", "u-12"]
    assert [entry.score for entry in profile.top_underserved] == [20.0, 15.0, 12.0]
    assert all(entry.band == "underserved" for entry in profile.top_underserved)

    assert [entry.outcome_id for entry in profile.top_overserved] == ["o-1", "o-5", "o-9"]
    assert [entry.score for entry in profile.top_overserved] == [1.0, 5.0, 9.0]
    assert all(entry.band == "overserved" for entry in profile.top_overserved)


def test_top_lists_are_capped_at_top_limit() -> None:
    profile = _profile(
        [
            _outcome("u-12", 12.0),
            _outcome("u-15", 15.0),
            _outcome("u-11", 11.0),
            _outcome("u-20", 20.0),
            _outcome("o-9", 9.0),
            _outcome("o-2", 2.0),
            _outcome("o-5", 5.0),
            _outcome("o-1", 1.0),
        ]
    )

    assert len(profile.top_underserved) == TOP_LIMIT
    assert "u-11" not in [entry.outcome_id for entry in profile.top_underserved]

    assert len(profile.top_overserved) == TOP_LIMIT
    assert "o-9" not in [entry.outcome_id for entry in profile.top_overserved]


def test_top_entries_break_score_ties_by_outcome_id() -> None:
    profile = _profile(
        [
            _outcome("b", 12.0),
            _outcome("a", 12.0),
            _outcome("d", 12.0),
            _outcome("c", 12.0),
        ]
    )

    assert [entry.outcome_id for entry in profile.top_underserved] == ["a", "b", "c"]


@pytest.mark.parametrize(
    ("score", "expected_band"),
    [
        (10.0, "appropriate"),
        (10.000_001, "underserved"),
        (9.999_999, "overserved"),
    ],
)
def test_band_boundaries_match_the_shared_classifier(score: float, expected_band: str) -> None:
    profile = _profile([_outcome("o-1", score)])

    counts = {
        "underserved": profile.underserved_count,
        "appropriate": profile.appropriate_count,
        "overserved": profile.overserved_count,
    }
    assert counts[expected_band] == 1
    assert sum(counts.values()) == 1
    assert profile.measured_count == 1
    assert profile.measured_ratio == 1.0


@pytest.mark.parametrize("score", [math.nan, math.inf, -math.inf])
def test_a_non_finite_score_is_unscored_not_measured(score: float) -> None:
    profile = _profile([_outcome("o-1", score)])

    assert profile.measured_count == 0
    assert profile.unscored_count == 1
    assert profile.measured_ratio is None
    assert (
        profile.underserved_count,
        profile.appropriate_count,
        profile.overserved_count,
    ) == (0, 0, 0)
    assert profile.gaps == (
        "No member outcome is scored, so no servability can be read.",
        "1 member outcome(s) are unscored and are excluded above.",
    )


def test_the_ratio_denominator_is_named_so_nobody_assumes_people() -> None:
    assert _profile([]).ratio_denominator == "member outcomes"
