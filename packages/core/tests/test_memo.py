"""Pin the decision memo assembler (M3-11/ALH-97).

Readiness choices pinned here (the increment's blockers):

* **Assembly is deterministic and reads nothing.** ``build_memo`` takes records;
  the same records yield identical bytes and no store or clock is touched.
* **A missing section is omitted with a one-line reason**, the rule ``C1`` set.
  *What it is worth* says "no value estimate recorded" and renders no zero.
* **The memo is generated on read and never stored.** Building one writes no
  event and no row: the store is byte-identical afterwards.
* **An unknown decision raises**, so "no such decision" is never confused with
  an empty memo.
* **A full fixture produces every section**, pinned by a golden file.
* **No invented numbers.** Every numeral in the output exists in the inputs, and
  a value's unit and source travel with the number.
"""

from __future__ import annotations

import re
from pathlib import Path

import pytest
from agentic_odi_core.brief import (
    DRAFTED_LABEL,
    BriefInput,
    DraftedClaim,
    NarrativeDraft,
    NarratorError,
)
from agentic_odi_core.memo import (
    EMAIL_WORD_BUDGET,
    NO_CRITERIA_NOTE,
    NO_HOLES_NOTE,
    NO_VALUE_NOTE,
    SLACK_WORD_BUDGET,
    Memo,
    MemoClaim,
    MemoDecisionNotFoundError,
    MessageBudgetError,
    build_memo,
    narrate_memo,
    render_memo,
    render_memo_html,
    render_memo_markdown,
    render_stakeholder_message,
)
from agentic_odi_core.models import Bet, Decision, Evidence, Outcome, Rejection
from agentic_odi_core.repository import InMemoryRepository
from agentic_odi_core.schema import SCHEMA_VERSION
from agentic_odi_core.services import ODIService

GOLDEN = Path(__file__).parent / "golden" / "memo_fixture_decision.md"

#: Fixed-id records so the golden file is byte-stable across runs.
_FIXTURE_DECISION = Decision(
    id="dec-1",
    job_id="job-1",
    chosen_outcome_ids=["out-1"],
    rejected=[Rejection(outcome_id="out-2", reason="Support cost is already low.")],
    rationale="Publishing speed blocks every release.",
    decided_by="alex",
    decided_at="2026-01-02T00:00:00Z",
)

_FIXTURE_OUTCOMES = (
    Outcome(
        id="out-1",
        job_id="job-1",
        statement="Minimize the time it takes to publish a plugin when a release is ready",
        importance=9.0,
        satisfaction=3.0,
        opportunity_score=15.0,
        value_estimate=250000.0,
        value_unit="currency",
        value_basis="market",
        value_source="Gartner 2026",
    ),
    Outcome(
        id="out-2",
        job_id="job-1",
        statement="Minimize the cost of supporting a plugin when it ships",
        importance=5.0,
        satisfaction=7.0,
    ),
)

#: The same chosen outcome with no value estimate: worth is unknown, not zero.
_UNSIZED_OUTCOMES = (
    Outcome(
        id="out-1",
        job_id="job-1",
        statement="Minimize the time it takes to publish a plugin when a release is ready",
        importance=9.0,
        satisfaction=3.0,
        opportunity_score=15.0,
    ),
    Outcome(
        id="out-2",
        job_id="job-1",
        statement="Minimize the cost of supporting a plugin when it ships",
        importance=5.0,
        satisfaction=7.0,
        opportunity_score=3.0,
    ),
)

_FIXTURE_EVIDENCE = (
    Evidence(
        source_name="Interview 7",
        source_kind="manual",
        name="interview-7",
        content="Publishing is the slowest step in my week",
        job_id="job-1",
        outcome_id="out-1",
    ),
)


class _FixedBet:
    """A bet record with fixed ids, matching the ``MemoBetRecord`` shape."""

    outcome_id = "out-1"
    hypothesis = "Publishing gets under 5 minutes"
    target = 6.0
    measure_by = "2026-04-01"


def _full_memo():
    return build_memo(
        _FIXTURE_DECISION,
        outcomes=_FIXTURE_OUTCOMES,
        evidence=_FIXTURE_EVIDENCE,
        bets=(_FixedBet(),),
    )


def _all_numerals(text: str) -> list[str]:
    return re.findall(r"\d+(?:\.\d+)?", text)


def test_golden_file_matches_exactly() -> None:
    assert render_memo(_full_memo()) == GOLDEN.read_text(encoding="utf-8")


def test_same_records_yield_identical_bytes() -> None:
    assert render_memo(_full_memo()) == render_memo(_full_memo())


def test_a_fully_populated_decision_produces_every_section() -> None:
    text = render_memo(_full_memo())
    for section in (
        "## Decision",
        "## Why now",
        "## What the evidence says",
        "## What we are not doing",
        "## What it is worth",
        "## How we will know",
        "## What we do not know",
        "## Sources",
    ):
        assert section in text


def test_a_decision_with_no_value_estimate_omits_it_with_a_reason() -> None:
    memo = build_memo(
        Decision(
            id="dec-1",
            job_id="job-1",
            chosen_outcome_ids=["out-1"],
            rationale="Publishing speed blocks every release.",
            decided_by="alex",
            decided_at="2026-01-02T00:00:00Z",
        ),
        outcomes=_UNSIZED_OUTCOMES,
        evidence=_FIXTURE_EVIDENCE,
    )
    text = render_memo(memo)
    assert NO_VALUE_NOTE in text
    # No zero is ever rendered in place of an unknown worth.
    assert "0 currency" not in text


def test_a_decision_with_no_bet_says_which_step_is_missing() -> None:
    memo = build_memo(
        _FIXTURE_DECISION,
        outcomes=_FIXTURE_OUTCOMES,
        evidence=_FIXTURE_EVIDENCE,
    )
    text = render_memo(memo)
    assert NO_CRITERIA_NOTE in text
    assert "No bet recorded" in text


def test_no_holes_says_that_absence_is_not_proof() -> None:
    memo = build_memo(
        _FIXTURE_DECISION,
        outcomes=_FIXTURE_OUTCOMES,
        evidence=_FIXTURE_EVIDENCE,
    )
    assert NO_HOLES_NOTE in render_memo(memo)


def test_recorded_holes_are_listed() -> None:
    memo = build_memo(
        _FIXTURE_DECISION,
        outcomes=_FIXTURE_OUTCOMES,
        evidence=_FIXTURE_EVIDENCE,
        holes=("No interviews with enterprise admins yet",),
    )
    assert "- No interviews with enterprise admins yet" in render_memo(memo)


def test_recorded_criteria_are_listed() -> None:
    class _Criterion:
        statement = "Publish time under 5 minutes for 80% of releases"

    memo = build_memo(
        _FIXTURE_DECISION,
        outcomes=_FIXTURE_OUTCOMES,
        evidence=_FIXTURE_EVIDENCE,
        criteria=(_Criterion(),),
    )
    assert "- Publish time under 5 minutes for 80% of releases" in render_memo(memo)


def test_an_unknown_decision_raises_rather_than_rendering_an_empty_memo() -> None:
    service = ODIService(InMemoryRepository())
    with pytest.raises(MemoDecisionNotFoundError):
        service.build_memo("no-such-decision")


def test_a_superseded_decision_is_marked_as_the_record() -> None:
    service = ODIService(InMemoryRepository())
    job = service.add_job("Publish a plugin")
    first = service.add_outcome(
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
        at="2026-01-01T00:00:00Z",
    )
    second = service.add_outcome(
        job.id,
        "Minimize the cost of supporting a plugin when it ships",
        5.0,
        7.0,
        at="2026-01-01T00:00:00Z",
    )
    original = service.record_decision(
        job.id,
        [first.id],
        rationale="Publishing speed blocks every release.",
        decided_by="alex",
        decided_at="2026-01-02T00:00:00Z",
    )
    service.record_decision(
        job.id,
        [second.id],
        rationale="Support cost turned out to matter more.",
        decided_by="alex",
        decided_at="2026-02-02T00:00:00Z",
        supersedes=original.id,
    )
    text = render_memo(service.build_memo(original.id))
    assert "Superseded by" in text
    assert "not the current choice" in text


def test_building_a_memo_writes_nothing() -> None:
    service = ODIService(InMemoryRepository())
    job = service.add_job("Publish a plugin")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
        at="2026-01-01T00:00:00Z",
    )
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="Publishing speed blocks every release.",
        decided_by="alex",
        decided_at="2026-01-02T00:00:00Z",
    )

    def snapshot() -> str:
        repo = service.repo
        parts = {
            "decisions": [d.model_dump(mode="json") for d in repo.decisions.values()],
            "bets": [b.model_dump(mode="json") for b in repo.bets.values()],
            "outcomes": [o.model_dump(mode="json") for o in repo.outcomes.values()],
            "snapshots": [s.model_dump(mode="json") for s in repo.score_snapshots],
        }
        return repr(parts)

    before = snapshot()
    render_memo(service.build_memo(decision.id))
    assert snapshot() == before


def test_every_numeral_in_output_exists_in_the_records() -> None:
    memo = _full_memo()
    text = render_memo(memo)

    allowed: set[str] = set()
    for source in (
        memo.decision_id,
        memo.job_id,
        memo.decided_at,
        memo.rationale,
        memo.decided_by,
        memo.confidence,
        memo.why_now,
    ):
        allowed |= set(_all_numerals(source))
    for claim in memo.chosen:
        allowed |= set(_all_numerals(claim.outcome_id))
        allowed |= set(_all_numerals(claim.statement or ""))
        if claim.score is not None:
            allowed.add(f"{claim.score:g}")
        if claim.n is not None:
            allowed.add(str(claim.n))
    for rejection in memo.rejected:
        allowed |= set(_all_numerals(rejection.outcome_id))
        allowed |= set(_all_numerals(rejection.reason))
        allowed |= set(_all_numerals(rejection.statement or ""))
    for source in memo.sources:
        allowed |= set(_all_numerals(source))
    if memo.value_estimate is not None:
        allowed.add(f"{memo.value_estimate:g}")
    if memo.value_n is not None:
        allowed.add(str(memo.value_n))
    allowed |= set(_all_numerals(memo.value_source or ""))
    if memo.bet is not None:
        allowed.add(f"{memo.bet.target:g}")
        allowed |= set(_all_numerals(memo.bet.measure_by))
        allowed |= set(_all_numerals(memo.bet.hypothesis))
    for hole in memo.holes:
        allowed |= set(_all_numerals(hole))

    for numeral in _all_numerals(text):
        assert numeral in allowed, f"numeral {numeral!r} in memo is not in the records"


def test_a_value_number_travels_with_its_unit_and_source() -> None:
    text = render_memo(_full_memo())
    line = next(line for line in text.splitlines() if "250000" in line)
    assert "currency" in line
    assert "market" in line
    assert "Gartner 2026" in line


def test_recorded_text_is_escaped() -> None:
    decision = Decision(
        id="dec-1",
        job_id="job-1",
        chosen_outcome_ids=["out-1"],
        rationale="Upgrades break <script>alert(1)</script> my setup.",
        decided_by="alex",
        decided_at="2026-01-02T00:00:00Z",
    )
    text = render_memo(build_memo(decision, outcomes=_FIXTURE_OUTCOMES, evidence=()))
    assert "<script>" not in text
    assert "&lt;script&gt;" in text


def test_a_chosen_outcome_that_no_longer_exists_is_still_named() -> None:
    """An orphaned chosen outcome is named, not dropped: the decision is the record."""
    decision = Decision(
        id="dec-1",
        job_id="job-1",
        chosen_outcome_ids=["out-1", "out-gone"],
        rationale="Because.",
        decided_by="alex",
        decided_at="2026-01-02T00:00:00Z",
    )
    memo = build_memo(decision, outcomes=_FIXTURE_OUTCOMES, evidence=())
    text = render_memo(memo)
    assert "`out-gone`" in text
    assert "score not measured" in text


# --- Stakeholder message (M3-12/ALH-98) -----------------------------------
#
# Readiness choices pinned here:
# * One assembly function with a ``channel`` parameter; the budget is a hard
#   word cap (120 Slack, 200 email).
# * The largest unknown and a supplied link are never dropped; a budget that
#   cannot fit them raises rather than silently omitting the caveat.
# * The Slack variant carries no markdown heading, because a heading renders as
#   a literal ``#`` there.
# * Every number in the message exists in the memo's inputs.


def _full_memo_with_hole():
    return build_memo(
        _FIXTURE_DECISION,
        outcomes=_FIXTURE_OUTCOMES,
        evidence=_FIXTURE_EVIDENCE,
        bets=(_FixedBet(),),
        holes=("No interviews with enterprise admins yet",),
    )


def test_a_fully_populated_decision_fits_both_budgets() -> None:
    memo = _full_memo_with_hole()
    for channel, budget in (("slack", SLACK_WORD_BUDGET), ("email", EMAIL_WORD_BUDGET)):
        message = render_stakeholder_message(memo, channel=channel, link="https://x/memo")
        assert message.word_count <= budget
        assert message.body


def test_the_slack_variant_has_no_markdown_heading() -> None:
    message = render_stakeholder_message(_full_memo_with_hole(), channel="slack")
    assert not any(line.startswith("#") for line in message.body.splitlines())


def test_the_email_variant_carries_a_subject() -> None:
    message = render_stakeholder_message(_full_memo_with_hole(), channel="email")
    assert message.subject is not None
    assert message.subject.startswith("Decision:")


def test_the_unknown_is_never_dropped_for_length() -> None:
    memo = build_memo(
        _FIXTURE_DECISION,
        outcomes=_FIXTURE_OUTCOMES,
        evidence=_FIXTURE_EVIDENCE,
        holes=(" ".join(f"detail{i}" for i in range(90)),),
    )
    message = render_stakeholder_message(memo, channel="slack")
    assert "What we still do not know" in message.body
    assert "unknown" not in message.dropped


def test_a_budget_that_cannot_fit_the_caveat_raises_rather_than_truncating() -> None:
    memo = build_memo(
        _FIXTURE_DECISION,
        outcomes=_FIXTURE_OUTCOMES,
        evidence=_FIXTURE_EVIDENCE,
        holes=(" ".join(f"word{i}" for i in range(400)),),
    )
    with pytest.raises(MessageBudgetError):
        render_stakeholder_message(memo, channel="slack")


def test_dropping_the_action_is_reported_and_keeps_the_unknown() -> None:
    # A value sentence with a long basis pushes the message over budget, so the
    # lowest-priority sentence (action) is dropped and reported, not the caveat.
    long_basis = " ".join(f"basis{i}" for i in range(90))
    memo = Memo(
        decision_id="dec-1",
        job_id="job-1",
        decided_at="2026-01-02T00:00:00Z",
        decided_by="alex",
        rationale="Publishing speed blocks every release.",
        confidence="medium",
        superseded_by=None,
        superseded_at=None,
        why_now="This decision was recorded on 2026-01-02.",
        chosen=(
            MemoClaim(
                outcome_id="out-1",
                statement="Minimize the time it takes to publish a plugin when a release is ready",
                score=15.0,
                band="very high",
                n=1,
            ),
        ),
        value_estimate=250000.0,
        value_unit="currency",
        value_basis="market",
        value_source=long_basis,
        holes=("No interviews with enterprise admins yet",),
    )
    message = render_stakeholder_message(memo, channel="slack")
    assert "action" in message.dropped
    assert "What we still do not know" in message.body


def test_an_unknown_channel_is_refused() -> None:
    with pytest.raises(ValueError):
        render_stakeholder_message(_full_memo_with_hole(), channel="carrier-pigeon")


def test_every_numeral_in_the_message_exists_in_the_records() -> None:
    memo = _full_memo_with_hole()
    message = render_stakeholder_message(memo, channel="email", link="https://x/memo-1")
    allowed: set[str] = set(_all_numerals(message.link or ""))
    for claim in memo.chosen:
        if claim.score is not None:
            allowed.add(f"{claim.score:g}")
        if claim.n is not None:
            allowed.add(str(claim.n))
    if memo.value_estimate is not None:
        allowed.add(f"{memo.value_estimate:g}")
    allowed |= set(_all_numerals(memo.value_source or ""))
    for hole in memo.holes:
        allowed |= set(_all_numerals(hole))
    allowed |= set(_all_numerals(memo.rationale))
    allowed |= set(_all_numerals(memo.why_now))
    for numeral in _all_numerals(message.body):
        assert numeral in allowed, f"numeral {numeral!r} in message is not in the records"


def test_an_unknown_decision_raises_for_the_message() -> None:
    service = ODIService(InMemoryRepository())
    with pytest.raises(MemoDecisionNotFoundError):
        service.build_stakeholder_message("no-such-decision")


def test_building_a_message_writes_nothing() -> None:
    service = ODIService(InMemoryRepository())
    job = service.add_job("Publish a plugin")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
        at="2026-01-01T00:00:00Z",
    )
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="Publishing speed blocks every release.",
        decided_by="alex",
        decided_at="2026-01-02T00:00:00Z",
    )

    def snapshot() -> str:
        repo = service.repo
        return repr(
            {
                "decisions": [d.model_dump(mode="json") for d in repo.decisions.values()],
                "outcomes": [o.model_dump(mode="json") for o in repo.outcomes.values()],
            }
        )

    before = snapshot()
    service.build_stakeholder_message(decision.id, channel="slack")
    assert snapshot() == before


# ----------------------------------------------- export + narrate (M3-11.2/ALH-171)


class _ExportNarrator:
    """A fixture narrator that returns a fixed draft. No model is involved."""

    def __init__(self, draft: NarrativeDraft) -> None:
        self._draft = draft

    def draft(self, brief: BriefInput) -> NarrativeDraft:
        return self._draft


def _export_memo():
    return _full_memo()


def test_default_markdown_export_is_byte_identical_to_the_factual_memo() -> None:
    memo = _export_memo()
    assert render_memo_markdown(memo) == render_memo(memo)
    assert render_memo_markdown(memo, narrative=None) == render_memo(memo)


def test_a_narrated_markdown_export_appends_one_labelled_block() -> None:
    memo = _export_memo()
    narrator = _ExportNarrator(
        NarrativeDraft(
            recommendation=(DraftedClaim("Invest in publishing speed.", ("out-1",)),),
        )
    )
    narrative = narrate_memo(memo, narrator)
    text = render_memo_markdown(memo, narrative=narrative)
    assert text.startswith(render_memo(memo).rstrip("\n"))
    assert f"## {DRAFTED_LABEL}" in text
    assert "Invest in publishing speed." in text


def test_a_fabricated_numeral_is_dropped_and_recorded_not_printed() -> None:
    """The framing paragraph inherits M3-04's numeral guarantee."""
    memo = _export_memo()
    narrator = _ExportNarrator(
        NarrativeDraft(
            recommendation=(DraftedClaim("Publishing takes 99 hours.", ("out-1",)),),
        )
    )
    narrative = narrate_memo(memo, narrator)
    # Nothing survived: the sentence is not printed as a claim.
    assert narrative.is_empty
    assert "99" not in (narrative.recommendation or "")
    assert any("99" in drop.reason for drop in narrative.dropped)
    # It is *recorded* in the dropped list, so the omission is visible.
    text = render_memo_markdown(memo, narrative=narrative)
    assert "Dropped, with the reason" in text
    assert any("99" in drop.reason for drop in narrative.dropped)


def test_a_narrated_export_with_nothing_surviving_is_the_factual_memo() -> None:
    memo = _export_memo()
    narrator = _ExportNarrator(NarrativeDraft())
    narrative = narrate_memo(memo, narrator)
    assert render_memo_markdown(memo, narrative=narrative) == render_memo(memo)


def test_a_narrator_failure_still_exports_the_factual_memo() -> None:
    class _Broken:
        def draft(self, brief: BriefInput) -> NarrativeDraft:
            raise NarratorError("model unavailable")

    memo = _export_memo()
    narrative = narrate_memo(memo, _Broken())
    text = render_memo_markdown(memo, narrative=narrative)
    assert render_memo(memo).rstrip("\n") in text
    assert any("narrator failed" in drop.reason for drop in narrative.dropped)


def test_html_export_is_standalone_and_carries_version_and_time() -> None:
    memo = _export_memo()
    document = render_memo_html(
        memo,
        source="decision dec-1",
        generated_at="2026-10-29T12:00:00Z",
        schema_version=SCHEMA_VERSION,
    )
    assert document.startswith("<!DOCTYPE html>")
    assert "<style>" in document
    assert "2026-10-29T12:00:00Z" in document
    assert f"Schema version: {SCHEMA_VERSION}" in document
    assert "http://" not in document and "https://" not in document
    # The facts travel: the chosen outcome and its score are in the document.
    assert "out-1" in document
    assert "15" in document


def test_html_export_escapes_hostile_text() -> None:
    decision = Decision(
        id="dec-1",
        job_id="job-1",
        chosen_outcome_ids=["out-1"],
        rationale="<script>alert(1)</script>",
        decided_by="alex",
        decided_at="2026-01-02T00:00:00Z",
    )
    memo = build_memo(decision, outcomes=_FIXTURE_OUTCOMES, evidence=_FIXTURE_EVIDENCE)
    document = render_memo_html(
        memo, source="job <b>1</b>", generated_at="2026-10-29", schema_version=1
    )
    # No live markup: the quote's angle brackets are entities, so nothing runs.
    assert "<script>alert" not in document
    assert "<b>1</b>" not in document
    assert "alert(1)" in document
    assert "job &lt;b&gt;1&lt;/b&gt;" in document


def test_exporting_writes_nothing() -> None:
    service = ODIService(InMemoryRepository())
    job = service.add_job("Publish a plugin")
    outcome = service.add_outcome(
        job.id,
        "Minimize the time it takes to publish a plugin when a release is ready",
        9.0,
        3.0,
        at="2026-01-01T00:00:00Z",
    )
    decision = service.record_decision(
        job.id,
        [outcome.id],
        rationale="Publishing speed blocks every release.",
        decided_by="alex",
        decided_at="2026-01-02T00:00:00Z",
    )
    before = repr([d.model_dump(mode="json") for d in service.repo.decisions.values()])
    memo = service.build_memo(decision.id)
    render_memo_markdown(memo)
    render_memo_html(memo, source="x", generated_at="y", schema_version=1)
    after = repr([d.model_dump(mode="json") for d in service.repo.decisions.values()])
    assert before == after


def test_a_large_recorded_value_is_rendered_without_loss() -> None:
    outcomes = (
        Outcome(
            id="out-1",
            job_id="job-1",
            statement="Minimize publish time",
            importance=9.0,
            satisfaction=3.0,
            opportunity_score=15.0,
            value_estimate=1234567890.0,
            value_unit="currency",
            value_basis="market",
            value_source="Gartner 2026",
        ),
    )
    memo = build_memo(_FIXTURE_DECISION, outcomes=outcomes, evidence=())
    text = render_memo_markdown(memo)
    assert "1234567890" in text
    assert "1.23457e+09" not in text


def test_an_overserved_outcome_is_not_called_an_unmet_need() -> None:
    outcomes = (
        Outcome(
            id="out-1",
            job_id="job-1",
            statement="Minimize publish time",
            importance=5.0,
            satisfaction=7.0,
            opportunity_score=3.0,
        ),
    )
    memo = build_memo(_FIXTURE_DECISION, outcomes=outcomes, evidence=())
    message = render_stakeholder_message(memo, channel="slack")
    assert "unmet need" not in message.body


def test_an_unmeasured_outcome_is_not_called_an_unmet_need() -> None:
    outcomes = (
        Outcome(
            id="out-1",
            job_id="job-1",
            statement="Minimize publish time",
            importance=5.0,
            satisfaction=7.0,
        ),
    )
    memo = build_memo(_FIXTURE_DECISION, outcomes=outcomes, evidence=())
    message = render_stakeholder_message(memo, channel="slack")
    assert "unmet need" not in message.body
    assert "not measured" in message.body


def test_every_recorded_unknown_survives_in_the_message() -> None:
    memo = build_memo(
        _FIXTURE_DECISION,
        outcomes=_FIXTURE_OUTCOMES,
        evidence=_FIXTURE_EVIDENCE,
        holes=("Sample skews to small teams", "Pricing data is stale"),
    )
    message = render_stakeholder_message(memo, channel="slack")
    assert "Sample skews to small teams" in message.body
    assert "Pricing data is stale" in message.body


def test_different_survey_counts_are_labelled_not_merged() -> None:
    outcomes = (
        Outcome(
            id="out-1",
            job_id="job-1",
            statement="Minimize publish time",
            importance=9.0,
            satisfaction=3.0,
            opportunity_score=15.0,
            score_method="survey",
            importance_n=100,
            satisfaction_n=5,
        ),
    )
    memo = build_memo(_FIXTURE_DECISION, outcomes=outcomes, evidence=())
    claim = memo.chosen[0]
    assert claim.n is None
    assert claim.importance_n == 100
    assert claim.satisfaction_n == 5
    text = render_memo_markdown(memo)
    assert "importance n=100, satisfaction n=5" in text


def test_a_bet_for_another_chosen_outcome_is_not_hidden() -> None:
    decision = Decision(
        id="dec-1",
        job_id="job-1",
        chosen_outcome_ids=["out-1", "out-2"],
        rationale="Publishing speed blocks every release.",
        decided_by="alex",
        decided_at="2026-01-02T00:00:00Z",
    )

    bet_record = Bet(
        decision_id="dec-1",
        outcome_id="out-2",
        hypothesis="Install failures halve",
        baseline=3.0,
        target=2.0,
        measure_by="2026-05-01",
    )
    memo = build_memo(
        decision,
        outcomes=_UNSIZED_OUTCOMES,
        evidence=(),
        bets=(bet_record,),
    )
    assert memo.bet is not None
    assert memo.bet.outcome_id == "out-2"
    text = render_memo_markdown(memo)
    assert "Bet for `out-2`" in text
    assert "No bet recorded" not in text
