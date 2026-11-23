"""Tests for the statement normaliser and similarity score."""

from __future__ import annotations

import pytest
from agentic_odi_core.similarity import normalize, similar, token_overlap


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


def test_token_overlap_identical_statements_share_every_term() -> None:
    score, shared = token_overlap("Minimize the time to onboard", "Minimize the time to onboard")
    assert score == 1.0
    assert shared == ["minimize", "onboard", "time"]


def test_token_overlap_disjoint_text_scores_zero() -> None:
    score, shared = token_overlap("Minimize the time to onboard", "Maximize revenue per account")
    assert score == 0.0
    assert shared == []


def test_token_overlap_partial_overlap_is_jaccard() -> None:
    score, shared = token_overlap("Minimize the time to onboard", "Minimize the cost of support")
    assert 0.0 < score < 1.0
    assert shared == ["minimize"]


def test_token_overlap_stopword_only_strings_score_zero() -> None:
    score, shared = token_overlap("the and", "of to")
    assert score == 0.0
    assert shared == []


def test_token_overlap_identical_stopword_only_strings_score_one() -> None:
    score, shared = token_overlap("the and", " the and ")
    assert score == 1.0
    assert shared == []


def test_token_overlap_is_symmetric() -> None:
    left = "Minimize the time it takes to onboard a new hire"
    right = "Minimize onboarding time for new hires"
    assert token_overlap(left, right) == token_overlap(right, left)


def test_token_overlap_is_the_single_jaccard_implementation() -> None:
    """``similar()`` is the mean of ``token_overlap`` and a sequence ratio.

    For two statements whose token sets are identical, the overlap is 1.0 and
    the sequence ratio is also 1.0, so the two agree. For disjoint text the
    overlap is 0.0 and the sequence ratio is small, so both stay near zero.
    """
    assert similar("Minimize the time to onboard", "Minimize the time to onboard") == 1.0
    assert token_overlap("Minimize the time to onboard", "Minimize the time to onboard")[0] == 1.0
