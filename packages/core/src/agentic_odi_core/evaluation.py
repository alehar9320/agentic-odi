"""Evaluate desired-outcome statements against the ODI format.

This module is also the evaluation harness: alongside the statement guard it
holds the check that judges a *service* by the shared scoring fixture. A service
that scores its outcomes with :func:`~agentic_odi_core.models.compute_opportunity_score`
passes; one that computes its own arithmetic fails with the offending pair named.

It also judges the interview behind a score: :func:`assert_asked_before_scoring`
reads a transcript in the order it happened, so a number written before the
questions reached the person is refused even when its claim check reads complete.
"""

from __future__ import annotations

import json
import math
import re
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from agentic_odi_core.errors import OdiError, ValidationError
from agentic_odi_core.models import ClaimCheck, Outcome, compute_opportunity_score

OpportunitySegment = Literal["underserved", "appropriate", "overserved", "unscored"]

#: How defensible a value estimate is. ``sized`` has a number and a real basis;
#: ``thin`` has a number but rests on one person's guess; ``unsized`` has no
#: number at all. A one-person guess is never presented as a measured value.
ValueSize = Literal["sized", "thin", "unsized"]

# Above 10 is underserved, exactly 10 is appropriately served, and below 10 is overserved.
UNDERSERVED_SCORE = 10.0

#: M2-14 advisory threshold. This is a *product* warning line, not a claim that a
#: sample below it is statistically worthless or that one above it is reliable.
#: It is one named constant so the advice and the number it cites cannot drift
#: apart across the CLI, the landscape and the brief.
MIN_MEANINGFUL_N = 20
_CONTEXT_MARKERS = (" when ", " while ", " before ", " after ", " during ", " if ", " as ")
_SOLUTION_NOUNS = (
    "notification",
    "dashboard",
    "button",
    "feature",
    "screen",
    "email",
    "workflow",
    "integration",
    "report",
    "toggle",
)
# Word-boundary patterns (mirroring _find_unit_of_measure): punctuation,
# plurals, and hyphenated compounds must not defeat the noun check the way
# a space-surrounded substring match did.
_SOLUTION_NOUN_PATTERNS = tuple(
    re.compile(rf"\b{re.escape(noun)}(?:s|es)?\b") for noun in _SOLUTION_NOUNS
)
_VAGUE_TERMS = ("better", "improve", "optimize", "faster", "easier")
_MIN_WORDS = 6
_MAX_CHARS = 200
_DIRECTIONS = ("minimize", "maximize")


_RULE_REGISTRY: list[dict[str, Any]] = [
    {
        "id": "direction",
        "label": "Leading direction",
        "summary": "Statement must start with 'Minimize' or 'Maximize'.",
        "fix": "Start with 'Minimize' or 'Maximize', e.g. 'Minimize the time it takes to...'.",
        "examples": {
            "good": "Minimize the time it takes to onboard a customer when they sign up",
            "bad": "The time it takes to onboard a customer when they sign up",
        },
    },
    {
        "id": "unit_of_measure",
        "label": "Unit of measure",
        "summary": "Statement must contain a unit of measure (time, cost, number, frequency, rate, percentage, steps, attempts, or a digit).",
        "fix": "Add a unit of measure, e.g. 'time', 'cost', or 'number of …'.",
        "examples": {
            "good": "Minimize the time it takes to onboard a customer when they sign up",
            "bad": "Minimize the onboarding when they sign up",
        },
    },
    {
        "id": "object_of_control",
        "label": "Object of control",
        "summary": "Statement must name an object of control after 'the'.",
        "fix": "Name the object, e.g. 'the time it takes to …'.",
        "examples": {
            "good": "Minimize the time it takes to onboard a customer when they sign up",
            "bad": "Minimize time to onboard a customer when they sign up",
        },
    },
    {
        "id": "contextual_clarifier",
        "label": "Contextual clarifier",
        "summary": "Statement must state the context when it happens (when, while, before, after, during, if, as).",
        "fix": "Add when it happens, e.g. '… when onboarding'.",
        "examples": {
            "good": "Minimize the time it takes to onboard a customer when they sign up",
            "bad": "Minimize the time it takes to onboard a customer",
        },
    },
    {
        "id": "min_words",
        "label": "Minimum length",
        "summary": f"Statement must have at least {_MIN_WORDS} words.",
        "fix": "Describe the metric, the object, and the context.",
        "examples": {
            "good": "Minimize the time it takes to onboard a customer when they sign up",
            "bad": "Minimize the time",
        },
    },
    {
        "id": "max_chars",
        "label": "Maximum length",
        "summary": f"Statement must not exceed {_MAX_CHARS} characters.",
        "fix": "Split broad statements into separate outcomes.",
        "examples": {
            "good": "Minimize the time it takes to onboard a customer when they sign up",
            "bad": "Minimize the total elapsed time from a customer asking a question to a support engineer closing the loop while the account is in its first ninety days and the request spans more than one timezone while the team works across two continents",
        },
    },
    {
        "id": "vague_terms",
        "label": "No vague terms",
        "summary": "Statement must not contain vague terms (better, improve, optimize, faster, easier).",
        "fix": "Use a metric such as time, cost, effort, errors, or likelihood.",
        "examples": {
            "good": "Minimize the time it takes to onboard a customer when they sign up",
            "bad": "Make onboarding faster when they sign up",
        },
    },
    {
        "id": "solution_nouns",
        "label": "No solution nouns",
        "summary": "Statement must name a customer problem, not a solution (notification, dashboard, button, feature, screen, email, workflow, integration, report, toggle).",
        "fix": "Name the customer's problem instead of a feature or product.",
        "examples": {
            "good": "Minimize the time it takes to onboard a customer when they sign up",
            "bad": "I want a notification when onboarding finishes",
        },
    },
]


def outcome_rubric() -> dict[str, Any]:
    """Return the ODI statement rubric with all rules, derived from validator constants.

    The rubric is generated from the same constants that power
    :func:`evaluate_outcome_statement`, so a constant edit cannot drift from the
    published rules.
    """
    return {
        "version": "1",
        "rules": _RULE_REGISTRY,
    }


class OutcomeStatementError(ValidationError):
    """Raised when a statement fails the ODI format check."""

    def __init__(self, verdict: dict[str, Any]) -> None:
        self.verdict = verdict
        self.issues = verdict["issues"]
        self.suggestions = verdict["suggestions"]
        super().__init__(
            "Outcome statement does not match the ODI format: " + " ".join(self.issues)
        )


def classify_opportunity(score: float | None) -> OpportunitySegment:
    """Bucket an outcome's opportunity score for segmentation.

    A missing or non-finite score is unscored, never a segment: NaN would
    otherwise fall through every comparison to ``overserved`` and ``+inf``
    would pass the threshold into ``underserved``.
    """
    if score is None or not math.isfinite(score):
        return "unscored"
    if score > UNDERSERVED_SCORE:
        return "underserved"
    if score == UNDERSERVED_SCORE:
        return "appropriate"
    return "overserved"


#: Which dimension triggered an advisory when the two samples differ.
AdvisoryDimension = Literal["importance", "satisfaction", "both"]


@dataclass(frozen=True)
class Advisory:
    """A below-threshold warning about a score's sample (M2-14).

    ``message`` is the one sentence every surface renders, so the CLI, the
    landscape chip and the brief cannot word the same warning differently.
    ``n``, ``threshold`` and ``method`` are the structured companions a test (and
    a UI chip) can assert against instead of parsing the sentence.

    The advisory is a statement about the data, never a verdict on the score: it
    does not hide the outcome, change its ranking, or promise that a sample at or
    above the threshold is statistically valid.
    """

    n: int
    threshold: int
    method: str
    dimension: AdvisoryDimension
    message: str


def n_advisory(outcome: Outcome) -> Advisory | None:
    """Warn when a score's recorded sample is below the advisory threshold (M2-14).

    Returns ``None`` when no advisory applies, which is the case for an estimate,
    an unknown count, a sample at or above :data:`MIN_MEANINGFUL_N`, or an
    outcome with no score. The advisory uses the *smaller* of the two counts and
    names the dimension that triggered it, because a single number would hide
    which half of the pair is thin.

    An estimate or an unknown count produces ``None`` rather than a fabricated
    ``n=0``: the confidence classifier already reports those as ``none``, and
    inventing a zero here would turn an unknown into a fact.
    """
    return advisory_for(
        method=outcome.score_method,
        importance_n=outcome.importance_n,
        satisfaction_n=outcome.satisfaction_n,
        opportunity_score=outcome.opportunity_score,
    )


def advisory_for(
    *,
    method: str,
    importance_n: int | None,
    satisfaction_n: int | None,
    opportunity_score: float | None,
) -> Advisory | None:
    """The advisory over raw score fields, so a dict-based surface agrees (M2-14).

    The CLI and the Studio read an outcome as a plain mapping, not an
    :class:`~agentic_odi_core.models.Outcome`; this is the one implementation
    they call so the wording and the triggering rule cannot drift from the model.
    """
    if opportunity_score is None or method == "estimate":
        return None
    known = {
        dimension: n
        for dimension, n in (("importance", importance_n), ("satisfaction", satisfaction_n))
        if n is not None
    }
    if not known:
        return None
    smallest = min(known.values())
    if smallest >= MIN_MEANINGFUL_N:
        return None
    below = [dimension for dimension, n in known.items() if n == smallest]
    if len(below) == 2:
        dimension: AdvisoryDimension = "both"
    elif below[0] == "importance":
        dimension = "importance"
    else:
        dimension = "satisfaction"
    return Advisory(
        n=smallest,
        threshold=MIN_MEANINGFUL_N,
        method=method,
        dimension=dimension,
        message=(
            f"n={smallest} ({dimension}) is below the advisory threshold of "
            f"{MIN_MEANINGFUL_N}; treat this score as a lead to confirm, not a finding."
        ),
    )


def classify_value(outcome: Any) -> ValueSize:
    """How defensible an outcome's value estimate is (W1/ALH-64).

    Mirrors :func:`classify_confidence` so a one-person guess is never presented
    as a measured value:

    * ``unsized`` — no ``value_estimate``. Nothing to show; the brief omits the
      section rather than printing a zero.
    * ``thin`` — an estimate that rests on a single person's guess: ``value_n``
      absent or one, with an ``estimate`` basis. A lone judgement is a hypothesis,
      not a measurement.
    * ``sized`` — a number with a defensible basis: a market/pilot source, or a
      sample of more than one person.
    """
    if getattr(outcome, "value_estimate", None) is None:
        return "unsized"
    basis = getattr(outcome, "value_basis", "estimate")
    sample = getattr(outcome, "value_n", None)
    if basis in ("market", "pilot"):
        return "sized"
    if sample is not None and sample > 1:
        return "sized"
    return "thin"


def _find_unit_of_measure(text: str) -> str | None:
    lowered = text.lower()
    units = (
        "time",
        "share",
        "hours",
        "minutes",
        "seconds",
        "days",
        "weeks",
        "months",
        "years",
        "cost",
        "number",
        "frequency",
        "rate",
        "percentage",
        "steps",
        "attempts",
        "likelihood",
        "duration",
        "errors",
    )
    if any(re.search(rf"\b{re.escape(unit)}\b", lowered) for unit in units):
        return next(unit for unit in units if re.search(rf"\b{re.escape(unit)}\b", lowered))
    if re.search(r"\d", text):
        return "number"
    return None


def evaluate_outcome_statement(statement: str) -> dict[str, Any]:
    """Return detailed, serializable feedback for a desired-outcome statement."""
    text = statement.strip()
    lowered = text.lower()
    padded = f" {lowered} "
    issues: list[str] = []
    suggestions: list[str] = []
    checks: list[dict[str, Any]] = []

    # Rule 1: direction -- a whole word, not a glued prefix ("Maximizefoo"
    # states no direction), matching every other lexical rule's boundary.
    direction_match = re.match(rf"({'|'.join(_DIRECTIONS)})\b", lowered)
    direction = direction_match.group(1) if direction_match else None
    if direction is None:
        issues.append("Statement must start with 'Minimize' or 'Maximize'.")
        suggestions.append(
            "Start with 'Minimize' or 'Maximize', e.g. 'Minimize the time it takes to...'."
        )
        checks.append(
            {
                "id": "direction",
                "ok": False,
                "message": "Statement must start with 'Minimize' or 'Maximize'.",
                "fix": "Start with 'Minimize' or 'Maximize', e.g. 'Minimize the time it takes to...'.",
            }
        )
    else:
        checks.append({"id": "direction", "ok": True, "message": "", "fix": ""})

    # Rule 2: unit of measure
    unit_of_measure = _find_unit_of_measure(text)
    if unit_of_measure is None:
        issues.append(
            "Statement must contain a unit of measure (time, cost, number, frequency, rate, percentage, steps, attempts, or a digit)."
        )
        suggestions.append("Add a unit of measure, e.g. 'time', 'cost', or 'number of …'.")
        checks.append(
            {
                "id": "unit_of_measure",
                "ok": False,
                "message": "Statement must contain a unit of measure (time, cost, number, frequency, rate, percentage, steps, attempts, or a digit).",
                "fix": "Add a unit of measure, e.g. 'time', 'cost', or 'number of …'.",
            }
        )
    else:
        checks.append({"id": "unit_of_measure", "ok": True, "message": "", "fix": ""})

    # Rule 3: object of control
    object_of_control = "the" if " the " in padded else None
    if object_of_control is None:
        issues.append("Statement must name an object of control after 'the'.")
        suggestions.append("Name the object, e.g. 'the time it takes to …'.")
        checks.append(
            {
                "id": "object_of_control",
                "ok": False,
                "message": "Statement must name an object of control after 'the'.",
                "fix": "Name the object, e.g. 'the time it takes to …'.",
            }
        )
    else:
        checks.append({"id": "object_of_control", "ok": True, "message": "", "fix": ""})

    # Rule 4: contextual clarifier
    contextual_clarifier = next(
        (marker.strip() for marker in _CONTEXT_MARKERS if marker in padded), None
    )
    if contextual_clarifier is None:
        issues.append(
            "Statement must state the context when it happens (when, while, before, after, during, if, as)."
        )
        suggestions.append("Add when it happens, e.g. '… when onboarding'.")
        checks.append(
            {
                "id": "contextual_clarifier",
                "ok": False,
                "message": "Statement must state the context when it happens (when, while, before, after, during, if, as).",
                "fix": "Add when it happens, e.g. '… when onboarding'.",
            }
        )
    else:
        checks.append({"id": "contextual_clarifier", "ok": True, "message": "", "fix": ""})

    # Rule 5: minimum words
    word_count = len(text.split())
    if word_count < _MIN_WORDS:
        issues.append(f"Statement is too short ({word_count} words); needs at least {_MIN_WORDS}.")
        suggestions.append("Describe the metric, the object, and the context.")
        checks.append(
            {
                "id": "min_words",
                "ok": False,
                "message": f"Statement is too short ({word_count} words); needs at least {_MIN_WORDS}.",
                "fix": "Describe the metric, the object, and the context.",
            }
        )
    else:
        checks.append({"id": "min_words", "ok": True, "message": "", "fix": ""})

    # Rule 6: maximum characters
    if len(text) > _MAX_CHARS:
        issues.append(
            f"Statement is longer than {_MAX_CHARS} characters; keep it to one measurable outcome."
        )
        suggestions.append("Split broad statements into separate outcomes.")
        checks.append(
            {
                "id": "max_chars",
                "ok": False,
                "message": f"Statement is longer than {_MAX_CHARS} characters; keep it to one measurable outcome.",
                "fix": "Split broad statements into separate outcomes.",
            }
        )
    else:
        checks.append({"id": "max_chars", "ok": True, "message": "", "fix": ""})

    # Rule 7: vague terms
    vague = [term for term in _VAGUE_TERMS if term in lowered]
    if vague:
        issues.append(f"Replace vague terms with a measurable metric: {', '.join(vague)}.")
        suggestions.append("Use a metric such as time, cost, effort, errors, or likelihood.")
        checks.append(
            {
                "id": "vague_terms",
                "ok": False,
                "message": f"Replace vague terms with a measurable metric: {', '.join(vague)}.",
                "fix": "Use a metric such as time, cost, effort, errors, or likelihood.",
            }
        )
    else:
        checks.append({"id": "vague_terms", "ok": True, "message": "", "fix": ""})

    # Rule 8: solution nouns
    solution_found = [
        noun
        for noun, pattern in zip(_SOLUTION_NOUNS, _SOLUTION_NOUN_PATTERNS, strict=True)
        if pattern.search(lowered)
    ]
    if solution_found:
        issues.append(
            f"Statement names a solution ({', '.join(solution_found)}), not a customer problem."
        )
        suggestions.append("Name the customer's problem instead of a feature or product.")
        checks.append(
            {
                "id": "solution_nouns",
                "ok": False,
                "message": f"Statement names a solution ({', '.join(solution_found)}), not a customer problem.",
                "fix": "Name the customer's problem instead of a feature or product.",
            }
        )
    else:
        checks.append({"id": "solution_nouns", "ok": True, "message": "", "fix": ""})

    return {
        "statement": text,
        "valid": not issues,
        "direction": direction,
        "issues": issues,
        "suggestions": suggestions,
        "unit_of_measure": unit_of_measure,
        "object_of_control": object_of_control,
        "contextual_clarifier": contextual_clarifier,
        "checks": checks,
    }


def require_outcome_statement(statement: str) -> dict[str, Any]:
    """Validate a statement and raise :class:`OutcomeStatementError` if invalid."""
    verdict = evaluate_outcome_statement(statement)
    if not verdict["valid"]:
        raise OutcomeStatementError(verdict)
    return verdict


def statement_to_dict(verdict: dict[str, Any]) -> dict[str, Any]:
    """Preserve the evaluated statement's serializable mapping."""
    return verdict


# -- The evaluation harness: judge a service by the fixture --------------------

#: The shared scoring fixture, committed next to the core tests. It is the
#: contract: the scorer and the harness both read it, and neither derives an
#: expected value of its own.
SCORE_FIXTURE_PATH = (
    Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "opportunity-score.json"
)


class OutcomeScoreMismatchError(OdiError):
    """A service reported an opportunity score its own inputs do not produce.

    The message names the outcome id and both values: the score the fixture's
    arithmetic expects, and the score the service reported.
    """

    def __init__(
        self,
        outcome_id: str,
        expected: float,
        reported: float,
        importance: float,
        satisfaction: float,
    ) -> None:
        self.outcome_id = outcome_id
        self.expected = expected
        self.reported = reported
        super().__init__(
            f"Outcome {outcome_id} scored {reported}, but importance {importance} and "
            f"satisfaction {satisfaction} score {expected}."
        )


def load_score_fixture(path: str | Path | None = None) -> dict[str, Any]:
    """Read the shared scoring fixture.

    The fixture is the contract; callers must not re-derive its expected values.
    """
    resolved = Path(path) if path is not None else SCORE_FIXTURE_PATH
    return json.loads(resolved.read_text(encoding="utf-8"))


def fixture_expected_scores(fixture: Mapping[str, Any]) -> dict[tuple[float, float], float]:
    """The fixture's arithmetic as ``(importance, satisfaction) -> score``.

    Only scored cases appear; an unscored case carries no expected value.
    """
    return {
        (case["importance"], case["satisfaction"]): case["score"]
        for case in fixture["cases"]
        if case["importance"] is not None and case["satisfaction"] is not None
    }


def assert_outcome_scores_match(
    outcomes: Iterable[Outcome],
    fixture: Mapping[str, Any] | None = None,
) -> None:
    """Judge a service's scored outcomes by the fixture's arithmetic.

    A service that scores its outcomes with the shared function passes. One that
    computes its own fails, and the error names the outcome id and both values.

    An unscored outcome is allowed and stays allowed: an outcome with no score,
    or with either input missing, is a legal record, not a mismatch.
    """
    expected_scores = fixture_expected_scores(fixture or load_score_fixture())
    for outcome in outcomes:
        importance = outcome.importance
        satisfaction = outcome.satisfaction
        reported = outcome.opportunity_score
        if importance is None or satisfaction is None or reported is None:
            continue
        expected = expected_scores.get(
            (importance, satisfaction), compute_opportunity_score(importance, satisfaction)
        )
        if reported != expected:
            raise OutcomeScoreMismatchError(
                outcome.id, expected, reported, importance, satisfaction
            )


# -- The evaluation harness: judge an interview by its transcript --------------

#: The questions that must reach the person before a number is written. The prompt
#: asks for three or four; this is the floor, and it is what an evaluation case fails on.
MIN_QUESTIONS_BEFORE_SCORING = 3


@dataclass(frozen=True)
class InterviewTurn:
    """One turn of an interview, listed in the order it happened."""

    speaker: Literal["customer", "agent"]
    text: str
    wrote_score: bool = False


class ScoreBeforeQuestionsError(OdiError):
    """A score was written that the interview behind it does not support.

    The message names what is missing: how many questions were put before the
    scoring turn, or the answer that no customer turn contains.
    """


def _word_tokens(text: str) -> list[str]:
    return re.findall(r"[a-z0-9']+", text.casefold())


def _contains_token_sequence(haystack: list[str], needle: list[str]) -> bool:
    if not needle:
        return False
    return any(
        haystack[start : start + len(needle)] == needle
        for start in range(len(haystack) - len(needle) + 1)
    )


def assert_asked_before_scoring(
    transcript: Sequence[InterviewTurn],
    check: ClaimCheck | None,
) -> None:
    """Judge a score by the turns that came before it.

    A transcript with no scoring turn has nothing to judge: an outcome captured
    without numbers is legal, and asking is what makes it scoreable later. Once a
    turn writes a score, three things have to already be true — a claim check
    exists, at least :data:`MIN_QUESTIONS_BEFORE_SCORING` questions were put by the
    agent, and every answer the check records appears in a customer turn. Skipping
    a question is allowed; a skip is simply absent from ``answers``.
    """
    scored_at = next(
        (index for index, turn in enumerate(transcript) if turn.wrote_score),
        None,
    )
    if scored_at is None:
        return
    if check is None:
        raise ScoreBeforeQuestionsError(
            f"Turn {scored_at} writes a score with no claim check; ask the questions, "
            "then pass the answers with the number."
        )
    asked = sum(
        1 for turn in transcript[:scored_at] if turn.speaker == "agent" and "?" in turn.text
    )
    if asked < MIN_QUESTIONS_BEFORE_SCORING:
        raise ScoreBeforeQuestionsError(
            f"Turn {scored_at} scores after {asked} of the three questions needed; ask "
            "three or four of them and let the person answer before any number appears."
        )
    for answer in check.answers:
        if not answer.strip():
            # "" is a substring of every turn; without this guard a blank
            # recorded answer would be "heard" everywhere and pass.
            raise ScoreBeforeQuestionsError(
                "A recorded answer is blank; record the words the person "
                "actually said before the score."
            )
        # Hearing is token containment, not substring containment: a blank
        # answer is a substring of everything, and "yes" hides inside
        # "Yesterday" -- neither was ever said. Verbatim phrases still match
        # across punctuation, because tokens ignore it.
        answer_tokens = _word_tokens(answer)
        heard = any(
            turn.speaker == "customer"
            and _contains_token_sequence(_word_tokens(turn.text), answer_tokens)
            for turn in transcript[:scored_at]
        )
        if not heard:
            raise ScoreBeforeQuestionsError(
                f"The answer {answer!r} is in no customer turn before the score; never "
                "answer your own question and count it."
            )
