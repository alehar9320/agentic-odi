"""Tests for the statement normaliser and similarity score."""

from __future__ import annotations

import pytest
from agentic_odi_core.similarity import (
    DUPLICATE_THRESHOLD,
    duplicate_suggestions,
    find_duplicate_groups,
    normalize,
    similar,
    token_overlap,
)


def test_normalize_lowercases_and_drops_punctuation() -> None:
    assert normalize("Minimize the time it takes to onboard!") == "minimize time takes onboard"


def test_normalize_drops_stopwords_and_collapses_whitespace() -> None:
    assert normalize("  the   QUICK  brown fox  ") == "quick brown fox"


def test_normalize_of_stopwords_only_is_empty() -> None:
    assert normalize("the and of to") == ""


def test_normalize_is_pinned_to_the_documented_vocabulary() -> None:
    # "with" is a stopword, "without" is not; a change to the list breaks this.
    assert normalize("with care") == "care"
    assert normalize("without care") == "without care"


@pytest.mark.parametrize(
    ("left", "right"),
    [
        ("Minimize the time it takes to onboard", "minimize time it takes onboard"),
        ("Maximize the number of steps", "Maximize the number steps"),
    ],
)
def test_similar_collapses_word_order_and_stopwords(left: str, right: str) -> None:
    assert similar(left, right) == 1.0


def test_similar_is_zero_for_two_different_stopword_only_strings() -> None:
    assert similar("the and", "of to") == 0.0


def test_similar_is_one_for_identical_stopword_only_strings() -> None:
    assert similar("the and", " the and ") == 1.0


def test_similar_is_between_zero_and_one_for_partial_overlap() -> None:
    score = similar("Minimize the time to onboard", "Minimize the cost of support")
    assert 0.0 < score < 1.0


def test_similar_is_symmetric() -> None:
    left = "Minimize the time it takes to onboard a new hire"
    right = "Minimize onboarding time for new hires"
    assert similar(left, right) == similar(right, left)


def test_unrelated_statements_score_low() -> None:
    assert similar("Minimize the time to onboard", "Maximize revenue per account") < 0.5


def test_token_overlap_identical_is_one_with_all_terms_shared() -> None:
    score, shared = token_overlap("Minimize the time to onboard", "minimize time onboard")
    assert score == 1.0
    assert shared == ["minimize", "onboard", "time"]


def test_token_overlap_disjoint_is_zero_with_no_shared_terms() -> None:
    score, shared = token_overlap("Minimize the time to onboard", "Maximize revenue per account")
    assert score == 0.0
    assert shared == []


def test_token_overlap_drops_stopwords_and_punctuation() -> None:
    score, shared = token_overlap("The music, fast!", "find new music")
    assert shared == ["music"]
    assert score == 1.0 / 4


def test_token_overlap_partial_overlap_is_between_zero_and_one() -> None:
    score, shared = token_overlap("Minimize the time to onboard", "Minimize time and cost")
    assert 0.0 < score < 1.0
    assert shared == ["minimize", "time"]


def test_token_overlap_stopword_only_is_zero() -> None:
    assert token_overlap("the and of", "to with") == (0.0, [])


def test_token_overlap_is_symmetric() -> None:
    left = "Minimize the time it takes to onboard a new hire"
    right = "Minimize onboarding time for new hires"
    assert token_overlap(left, right) == token_overlap(right, left)


def test_token_overlap_partial_overlap_returns_score_and_shared_terms() -> None:
    score, shared = token_overlap("minimize time to onboard", "minimize cost of support")
    assert 0.0 < score < 1.0
    assert shared == ["minimize"]


def test_token_overlap_shared_terms_sorted() -> None:
    score, shared = token_overlap("alpha beta gamma", "gamma alpha delta")
    assert shared == ["alpha", "gamma"]


class _Candidate:
    """The two attributes duplicate detection reads."""

    def __init__(self, candidate_id: str, statement: str) -> None:
        self.id = candidate_id
        self.statement = statement


def test_duplicate_groups_link_transitively() -> None:
    # A~B and B~C but not A~C: all three belong to one group.
    candidates = [
        _Candidate("a", "minimize onboarding time for new hires"),
        _Candidate("b", "minimize onboarding time for new hire"),
        _Candidate("c", "minimize onboarding times for new hire"),
    ]

    assert find_duplicate_groups(candidates, threshold=0.8) == [["a", "b", "c"]]


def test_duplicate_groups_ignore_a_lone_statement() -> None:
    assert find_duplicate_groups([_Candidate("a", "minimize onboarding time")]) == []


def test_duplicate_groups_are_deterministic_and_sorted() -> None:
    candidates = [
        _Candidate("z", "Minimize the time to onboard a new hire"),
        _Candidate("a", "Minimize the time to onboard a new hire."),
        _Candidate("m", "Maximize revenue per account"),
    ]

    assert find_duplicate_groups(candidates) == [["a", "z"]]
    assert find_duplicate_groups(list(reversed(candidates))) == [["a", "z"]]


def test_duplicate_threshold_is_the_documented_default() -> None:
    assert DUPLICATE_THRESHOLD == 0.82


def test_duplicate_suggestions_list_the_other_members_only() -> None:
    candidates = [
        _Candidate("a", "Minimize the time to onboard a new hire"),
        _Candidate("b", "Minimize the time to onboard a new hire."),
    ]

    assert duplicate_suggestions(candidates) == [("a", ["b"]), ("b", ["a"])]
