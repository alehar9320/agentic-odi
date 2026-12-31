"""SQLite-backed repository using append-only IntentStore for events/audit."""

from __future__ import annotations

import logging
import os
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Any

from pydantic import BaseModel

from agentic_odi_core.briefing import Briefing
from agentic_odi_core.errors import ConflictError
from agentic_odi_core.errors import ValidationError as OdiValidationError
from agentic_odi_core.events import DEFAULT_DEVICE, DEFAULT_WORKSPACE, Event
from agentic_odi_core.funnel import FUNNEL_EVENT, FUNNEL_RESET
from agentic_odi_core.intent_store import IntentStore
from agentic_odi_core.mapping import OutcomeProposal, ProposalStatus
from agentic_odi_core.models import (
    BRIEF_ID,
    V2MOM,
    Alternative,
    AlternativeLink,
    Bet,
    BetRecord,
    Brief,
    CandidateSolution,
    CandidateStatus,
    Conversation,
    CustomerOutcome,
    Decision,
    DecisionRecord,
    EntityType,
    Evidence,
    ExtractedCandidate,
    Interview,
    InterviewQuote,
    Job,
    Link,
    MeasurementRecord,
    Message,
    Observation,
    Outcome,
    OutcomeCandidate,
    ScheduledWork,
    ScoreSnapshot,
    Segment,
    Signal,
    Step,
    Strategy,
    Study,
    StudyUsage,
    SurveyInputSet,
    Theme,
    parse_iso_timestamp,
)
from agentic_odi_core.paths import default_odi_db_path
from agentic_odi_core.repository import (
    V2MOM_ID,
    Repository,
    compute_evidence_fingerprint,
    link_identity,
    page,
    rank_signals,
    signals_about,
    sort_outcomes,
    unread_signals,
    validate_model_update,
)

log = logging.getLogger(__name__)

#: Writes that are derived from the store rather than inputs to it. Their own
#: revision must not make a later derivation look stale. A briefing is a
#: derived read-model of a finished run: persisting it must not make
#: previously derived records appear stale. Signals are facts *about* the
#: store, and segmentation reads jobs, steps, and outcomes — never signals —
#: so recording one is not an input a later derivation would read.
_DERIVED_EVENT_TYPES: frozenset[str] = frozenset(
    {
        "SEGMENT_CREATED",
        "SEGMENT_UPDATED",
        "STRATEGY_CREATED",
        "STRATEGY_UPDATED",
        "STRATEGY_RECORDED",
        "SIGNAL_CREATED",
        "SIGNAL_READ",
        "SIGNAL_DISMISSED",
        "BRIEFING_WRITTEN",
    }
)

#: Non-entity events that share the log by design. Funnel analytics are
#: replayed straight from the store by the funnel reader; repository replay
#: intentionally does nothing with them (and must not warn -- every CLI
#: command that syncs would otherwise print it). Both funnel types are listed:
#: ``FUNNEL_RESET`` is written by ``stats reset``, so leaving it out warns on
#: an ordinary command and pollutes its output.
_IGNORED_EVENT_TYPES = frozenset({FUNNEL_EVENT, FUNNEL_RESET})

#: All writes that advance ``last_event_id`` without changing derivation inputs
#: (derived artifacts/signals plus chat, conversation, brief, observation,
#: scheduled-work, study usage, candidate solutions, and funnel writes).
#: Kept in parity with InMemoryRepository.
_NON_INPUT_EVENT_TYPES = (
    _DERIVED_EVENT_TYPES
    | _IGNORED_EVENT_TYPES
    | frozenset(
        {
            "CONVERSATION_CREATED",
            "CONVERSATION_UPDATED",
            "CONVERSATION_DELETED",
            "MESSAGE_CREATED",
            "BRIEF_SAVED",
            "OBSERVATION_CREATED",
            "OBSERVATION_UPDATED",
            "OBSERVATION_DELETED",
            "SCHEDULED_WORK_CREATED",
            "SCHEDULED_WORK_UPDATED",
            "SCHEDULED_WORK_DELETED",
            "STUDY_USAGE_RECORDED",
            "CANDIDATE_CREATED",
            "CANDIDATE_UPDATED",
            "CANDIDATE_DELETED",
        }
    )
)


class SQLiteRepository(Repository):
    def __init__(
        self,
        db_path: str | None = None,
        workspace_id: str | None = None,
        device_id: str | None = None,
    ) -> None:
        if db_path is not None and not str(db_path).strip():
            # "" would open SQLite's anonymous temp DB: writes succeed and
            # vanish on close. Refuse loudly instead (round 56).
            raise OdiValidationError(
                "db_path must not be blank: pass a file path, ':memory:', "
                "or omit it for the default store"
            )
        if db_path is None:
            db_path = str(default_odi_db_path())
        os.makedirs(os.path.dirname(db_path) or ".", exist_ok=True)
        self._lock = threading.RLock()
        self.db_path = db_path
        self._workspace_id = workspace_id or os.environ.get(
            "AGENTIC_ODI_WORKSPACE", DEFAULT_WORKSPACE
        )
        self._device_id = device_id or os.environ.get("AGENTIC_ODI_DEVICE_ID", DEFAULT_DEVICE)
        self.store = IntentStore(db_path, check_same_thread=False)
        self._last_event_id = 0
        self._last_input_event_id = 0
        self._legacy_method_ids: set[str] = set()
        self._method_backfilled_ids: set[str] = set()
        self._load_snapshot()
        self._backfill_outcome_method()

    def _load_snapshot(self) -> None:
        self.jobs: dict[str, Job] = {}
        self.steps: dict[str, Step] = {}
        self.outcomes: dict[str, Outcome] = {}
        self.proposals: dict[str, OutcomeProposal] = {}
        self.customer_outcomes: dict[str, CustomerOutcome] = {}
        self.alternatives: dict[str, Alternative] = {}
        self.alternative_links: dict[tuple[str, str], AlternativeLink] = {}
        self.evidence: dict[str, Evidence] = {}
        self.decisions: dict[str, Decision] = {}
        self.bets: dict[str, Bet] = {}
        self.score_snapshots: list[ScoreSnapshot] = []
        self.extracted_candidates: dict[str, ExtractedCandidate] = {}
        self.decision_records: dict[str, DecisionRecord] = {}
        self.bet_records: dict[str, BetRecord] = {}
        self.measurements: dict[str, MeasurementRecord] = {}
        self.signals: dict[str, Signal] = {}
        self.scheduled_work: dict[str, ScheduledWork] = {}
        self.survey_input_sets: dict[str, SurveyInputSet] = {}
        self.briefings: dict[str, Briefing] = {}
        self.segments: dict[str, Segment] = {}
        self.strategies: dict[str, Strategy] = {}
        self.candidates: dict[str, CandidateSolution] = {}
        self.v2mom: dict[str, V2MOM] = {}
        self.studies: dict[str, Study] = {}
        self.study_usage: dict[str, StudyUsage] = {}
        self.conversations: dict[str, Conversation] = {}
        self.messages: dict[str, Message] = {}
        self.observations: dict[str, Observation] = {}
        #: A workspace holds one brief, keyed by the fixed name the model declares.
        self.brief: dict[str, Brief] = {}
        self.interviews: dict[str, Interview] = {}
        self.quotes: dict[str, InterviewQuote] = {}
        self.outcome_candidates: dict[str, OutcomeCandidate] = {}
        self.links: dict[str, Link] = {}
        self.themes: dict[str, Theme] = {}
        self._last_event_id = 0
        self._last_input_event_id = 0
        self._legacy_method_ids = set()
        self._method_backfilled_ids = set()
        self._warned_unknown_event_types: set[str] = set()
        self._warned_merge_drops: set[tuple[str, str, str]] = set()
        for ev in self.store.get_stream(workspace_id=self._workspace_id, replay_order=True):
            self._apply_event(ev)

    def _backfill_outcome_method(self) -> None:
        """One-time migration: label legacy outcomes with their score method.

        Rows written before the method field existed are estimates by
        definition, so each gets an ``OUTCOME_METHOD_BACKFILLED`` event carrying
        ``score_method='estimate'``. The event is a no-op state-wise (the model
        default already produces it) but it is the auditable record that the
        label was applied rather than inferred. The pending set is derived from
        the replayed stream, so re-running adds no duplicate events.
        """
        pending = self._legacy_method_ids - self._method_backfilled_ids
        if not pending:
            return
        for outcome_id in sorted(pending):
            self.store.append(
                "OUTCOME_METHOD_BACKFILLED",
                {"id": outcome_id, "updates": {"score_method": "estimate"}},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
        self._sync()

    def _sync(self) -> None:
        # Only the events appended since the last apply. Reading the whole log
        # here made every repository read O(all events): a canvas assembly over
        # a 1,500-outcome store re-parsed 200k rows instead of 3k. ``after_id``
        # is a covering range scan on the rowid, which is the append order.
        for ev in self.store.get_stream(
            workspace_id=self._workspace_id, after_id=self._last_event_id
        ):
            self._apply_event(ev)

    def _apply_event(self, ev: Event) -> None:
        et = ev["type"]
        p = ev["payload"]
        if et == "JOB_CREATED":
            self.jobs[p["id"]] = Job.model_validate(p)
        elif et == "STEP_CREATED":
            self.steps[p["id"]] = Step.model_validate(p)
        elif et == "OUTCOME_CREATED":
            if "score_method" not in p:
                # A payload written before the method field existed: an estimate
                # by definition, labelled once by the method backfill.
                self._legacy_method_ids.add(p["id"])
            self.outcomes[p["id"]] = Outcome.model_validate(p)
        elif et == "OUTCOME_METHOD_BACKFILLED":
            self._method_backfilled_ids.add(p["id"])
            self._merge_updates(self.outcomes, p, Outcome)
        elif et == "CUSTOMER_OUTCOME_CREATED":
            self.customer_outcomes[p["id"]] = CustomerOutcome.model_validate(p)
        elif et == "DECISION_RECORDED":
            self.decisions[p["id"]] = Decision.model_validate(p)
        elif et == "DECISION_UPDATED":
            self._merge_updates(self.decisions, p, Decision)
        elif et == "BET_RECORDED":
            self.bets[p["id"]] = Bet.model_validate(p)
        elif et == "BET_UPDATED":
            self._merge_updates(self.bets, p, Bet)
        elif et == "SEGMENT_CREATED":
            self.segments[p["id"]] = Segment.model_validate(p)
        elif et == "SEGMENT_DELETED":
            segment_id = p["id"]
            self.segments.pop(segment_id, None)
            deleted_strategies = {
                k for k, v in self.strategies.items() if v.segment_id == segment_id
            }
            for key in deleted_strategies:
                del self.strategies[key]
            self._drop_links_for_ids(
                {(EntityType.SEGMENT, segment_id)}
                | {(EntityType.STRATEGY, key) for key in deleted_strategies}
            )
        elif et == "STRATEGY_RECORDED":
            self.strategies[p["id"]] = Strategy.model_validate(p)
        elif et == "SCORE_SNAPSHOT_RECORDED":
            self.score_snapshots.append(ScoreSnapshot.model_validate(p))
        elif et == "EVIDENCE_CREATED":
            self.evidence[p["id"]] = Evidence.model_validate(p)
        elif et == "EXTRACTED_CANDIDATE_CREATED":
            self.extracted_candidates[p["id"]] = ExtractedCandidate.model_validate(p)
        elif et == "DECISION_CREATED":
            self.decision_records[p["id"]] = DecisionRecord.model_validate(p)
        elif et == "BET_CREATED":
            self.bet_records[p["id"]] = BetRecord.model_validate(p)
        elif et == "MEASUREMENT_CREATED":
            self.measurements[p["id"]] = MeasurementRecord.model_validate(p)
        elif et == "SCORE_SNAPSHOT_RECORDED":
            self.score_snapshots.append(ScoreSnapshot.model_validate(p))
        elif et == "SURVEY_INPUTS_RETAINED":
            input_set = SurveyInputSet.model_validate(p)
            self.survey_input_sets[input_set.outcome_id] = input_set
        elif et == "SURVEY_INPUTS_DELETED":
            self.survey_input_sets.pop(p["outcome_id"], None)
        elif et == "INTERVIEW_CREATED":
            self.interviews[p["id"]] = Interview.model_validate(p)
        elif et == "QUOTE_CREATED":
            self.quotes[p["id"]] = InterviewQuote.model_validate(p)
        elif et == "OUTCOME_CANDIDATE_CREATED":
            self.outcome_candidates[p["id"]] = OutcomeCandidate.model_validate(p)
        elif et == "JOB_UPDATED":
            self._merge_updates(self.jobs, p, Job)
        elif et == "STEP_UPDATED":
            self._merge_updates(self.steps, p, Step)
        elif et == "OUTCOME_UPDATED":
            self._merge_updates(self.outcomes, p, Outcome)
        elif et == "CUSTOMER_OUTCOME_UPDATED":
            self._merge_updates(self.customer_outcomes, p, CustomerOutcome)
        elif et == "ALTERNATIVE_CREATED":
            self.alternatives[p["id"]] = Alternative.model_validate(p)
        elif et == "ALTERNATIVE_UPDATED":
            self._merge_updates(self.alternatives, p, Alternative)
        elif et == "ALTERNATIVE_DELETED":
            self.alternatives.pop(p["id"], None)
            for link_key in [k for k in self.alternative_links if k[1] == p["id"]]:
                del self.alternative_links[link_key]
        elif et == "ALTERNATIVE_LINKED":
            link = AlternativeLink.model_validate(p)
            self.alternative_links[(link.outcome_id, link.alternative_id)] = link
        elif et == "ALTERNATIVE_UNLINKED":
            self.alternative_links.pop((p["outcome_id"], p["alternative_id"]), None)
        elif et == "INTERVIEW_UPDATED":
            self._merge_updates(self.interviews, p, Interview)
        elif et == "OUTCOME_CANDIDATE_UPDATED":
            self._merge_updates(self.outcome_candidates, p, OutcomeCandidate)
        elif et == "JOB_DELETED":
            job_id = p["id"]
            self.jobs.pop(job_id, None)
            deleted_steps = {k for k, v in self.steps.items() if v.job_id == job_id}
            for key in deleted_steps:
                del self.steps[key]
            deleted_outcomes = {k for k, v in self.outcomes.items() if v.job_id == job_id}
            for key in deleted_outcomes:
                del self.outcomes[key]
            for key in [k for k, v in self.customer_outcomes.items() if v.job_id == job_id]:
                del self.customer_outcomes[key]
            for key in [k for k, v in self.extracted_candidates.items() if v.job_id == job_id]:
                del self.extracted_candidates[key]
            self._cascade_decisions()
            for key in [k for k, v in self.alternatives.items() if v.job_id == job_id]:
                del self.alternatives[key]
            deleted_segments = {k for k, v in self.segments.items() if v.job_id == job_id}
            for key in deleted_segments:
                del self.segments[key]
            deleted_strategies = {
                k for k, v in self.strategies.items() if v.segment_id in deleted_segments
            }
            for key in deleted_strategies:
                del self.strategies[key]
            self._drop_orphan_alternative_links()
            #: Do not destroy research evidence: unlink references to the removed
            #: job, its steps and its outcomes instead of deleting the rows.
            for key, record in list(self.evidence.items()):
                updates: dict[str, Any] = {}
                if record.job_id == job_id:
                    updates["job_id"] = None
                if record.step_id in deleted_steps:
                    updates["step_id"] = None
                if record.outcome_id in deleted_outcomes:
                    updates["outcome_id"] = None
                if updates:
                    current = record.model_dump(exclude_unset=True)
                    current.update(updates)
                    current["id"] = key
                    self.evidence[key] = Evidence.model_validate(current)
            #: The PR's decisions and bets hang off the removed job's outcomes,
            #: so they cascade; the evidence rows stay, unlinked.
            for key in [k for k, v in self.decisions.items() if v.job_id == job_id]:
                del self.decisions[key]
            for key in [
                k
                for k, v in self.bets.items()
                if v.decision_id not in self.decisions or v.outcome_id not in self.outcomes
            ]:
                del self.bets[key]
            self.score_snapshots = [
                s for s in self.score_snapshots if s.outcome_id in self.outcomes
            ]

            self._drop_orphan_survey_input_sets()
            for key in [k for k, v in self.interviews.items() if v.job_id == job_id]:
                del self.interviews[key]
                for quote_key in [q for q, v in self.quotes.items() if v.interview_id == key]:
                    del self.quotes[quote_key]
                for candidate_key in [
                    c for c, v in self.outcome_candidates.items() if v.interview_id == key
                ]:
                    del self.outcome_candidates[candidate_key]
            self._drop_links_for_ids(
                {(EntityType.JOB, job_id)}
                | {(EntityType.STEP, key) for key in deleted_steps}
                | {(EntityType.OUTCOME, key) for key in deleted_outcomes}
                | {(EntityType.SEGMENT, key) for key in deleted_segments}
                | {(EntityType.STRATEGY, key) for key in deleted_strategies}
            )
        elif et == "STEP_DELETED":
            step_id = p["id"]
            self.steps.pop(step_id, None)
            step_outcome_ids = {k for k, v in self.outcomes.items() if v.step_id == step_id}
            for key in step_outcome_ids:
                self.outcomes.pop(key, None)
            for key in [k for k, v in self.customer_outcomes.items() if v.step_id == step_id]:
                del self.customer_outcomes[key]
            for key in [k for k, v in self.extracted_candidates.items() if v.step_id == step_id]:
                del self.extracted_candidates[key]
            self._cascade_decisions()
            for key in [
                k
                for k, v in self.bets.items()
                if v.decision_id not in self.decisions or v.outcome_id not in self.outcomes
            ]:
                del self.bets[key]
            self.score_snapshots = [
                s for s in self.score_snapshots if s.outcome_id in self.outcomes
            ]
            self._drop_orphan_alternative_links()
            #: Unlink evidence instead of destroying it.
            for key, record in list(self.evidence.items()):
                evidence_updates: dict[str, Any] = {}
                if record.step_id == step_id:
                    evidence_updates["step_id"] = None
                if record.outcome_id in step_outcome_ids:
                    evidence_updates["outcome_id"] = None
                if evidence_updates:
                    current = record.model_dump(exclude_unset=True)
                    current.update(evidence_updates)
                    current["id"] = key
                    self.evidence[key] = Evidence.model_validate(current)
            self._drop_orphan_survey_input_sets()
            self._drop_links_for_ids(
                {(EntityType.STEP, step_id)}
                | {(EntityType.OUTCOME, key) for key in step_outcome_ids}
            )
        elif et == "OUTCOME_DELETED":
            outcome_id = p["id"]
            self.outcomes.pop(outcome_id, None)
            self.score_snapshots = [s for s in self.score_snapshots if s.outcome_id != outcome_id]
            self.survey_input_sets.pop(outcome_id, None)
            self._drop_orphan_alternative_links()
            #: Unlink evidence instead of destroying it: point outcome_id to NULL
            #: so the quote survives the outcome's removal.
            for key, record in list(self.evidence.items()):
                if record.outcome_id == outcome_id:
                    current = record.model_dump(exclude_unset=True)
                    current["outcome_id"] = None
                    current["id"] = key
                    self.evidence[key] = Evidence.model_validate(current)
            for key in [
                k for k, v in self.extracted_candidates.items() if v.outcome_id == outcome_id
            ]:
                del self.extracted_candidates[key]
            self._cascade_decisions()
            for key in [
                k
                for k, v in self.bets.items()
                if v.decision_id not in self.decisions or v.outcome_id not in self.outcomes
            ]:
                del self.bets[key]
            self._drop_links_for_ids({(EntityType.OUTCOME, outcome_id)})
        elif et == "EVIDENCE_DELETED":
            evidence_id = p["id"]
            self.evidence.pop(evidence_id, None)
            self._drop_links_for_ids({(EntityType.EVIDENCE, evidence_id)})
        elif et == "EVIDENCE_UPDATED":
            self._merge_updates(self.evidence, p, Evidence)
        elif et == "EXTRACTED_CANDIDATE_UPDATED":
            self._merge_updates(self.extracted_candidates, p, ExtractedCandidate)
        elif et == "EXTRACTED_CANDIDATE_DELETED":
            self.extracted_candidates.pop(p["id"], None)
        elif et == "DECISION_DELETED":
            decision_id = p["id"]
            self.decision_records.pop(decision_id, None)
            for key in [k for k, v in self.bet_records.items() if v.decision_id == decision_id]:
                del self.bet_records[key]
        elif et == "BET_DELETED":
            bet_id = p["id"]
            self.bet_records.pop(bet_id, None)
            for key in [k for k, v in self.measurements.items() if v.bet_id == bet_id]:
                del self.measurements[key]
        elif et == "MEASUREMENT_DELETED":
            self.measurements.pop(p["id"], None)
        elif et == "SCHEDULED_WORK_CREATED":
            self.scheduled_work[p["id"]] = ScheduledWork.model_validate(p)
        elif et == "SCHEDULED_WORK_UPDATED":
            self._merge_updates(self.scheduled_work, p, ScheduledWork)
        elif et == "SCHEDULED_WORK_DELETED":
            self.scheduled_work.pop(p["id"], None)

        elif et == "INTERVIEW_DELETED":
            interview_id = p["id"]
            self.interviews.pop(interview_id, None)
            # Replay must reproduce the cascade: prefer the recorded ids, but
            # fall back to the live mapping for events written before the ids
            # were recorded, so an old log still converges.
            cascade = p.get("cascaded_quote_ids")
            if cascade is None:
                cascade = [k for k, v in self.quotes.items() if v.interview_id == interview_id]
            for quote_id in cascade:
                self.quotes.pop(quote_id, None)
            candidate_cascade = p.get("cascaded_candidate_ids")
            if candidate_cascade is None:
                candidate_cascade = [
                    c for c, v in self.outcome_candidates.items() if v.interview_id == interview_id
                ]
            for candidate_id in candidate_cascade:
                self.outcome_candidates.pop(candidate_id, None)
            # Evidence is kept; only its quote pointer is nulled, so a decision
            # made from the evidence survives the transcript being deleted.
            evidence_cascade = p.get("cascaded_evidence_ids")
            if evidence_cascade is None:
                evidence_cascade = [
                    k for k, v in self.evidence.items() if v.raw.get("interview_id") == interview_id
                ]
            for evidence_id in evidence_cascade:
                evidence = self.evidence.get(evidence_id)
                if evidence is not None:
                    evidence.raw["quote_id"] = None
        elif et == "CANDIDATE_DELETED":
            self.candidates.pop(p["id"], None)
        elif et == "OUTCOME_CANDIDATE_DELETED":
            self.outcome_candidates.pop(p["id"], None)
        elif et == "CUSTOMER_OUTCOME_DELETED":
            self.customer_outcomes.pop(p["id"], None)
        elif et == "SIGNAL_CREATED":
            self.signals[p["id"]] = Signal.model_validate(p)
        elif et == "SIGNAL_READ":
            self._merge_updates(self.signals, p, Signal)
        elif et == "SIGNAL_DISMISSED":
            self._merge_updates(self.signals, p, Signal)
        elif et == "BRIEFING_WRITTEN":
            briefing = Briefing.from_dict(p)
            self.briefings[briefing.run_id] = briefing
        elif et == "SEGMENT_CREATED":
            self.segments[p["id"]] = Segment.model_validate(p)
        elif et == "SEGMENT_UPDATED":
            self._merge_updates(self.segments, p, Segment)
        elif et == "STRATEGY_CREATED":
            self.strategies[p["id"]] = Strategy.model_validate(p)
        elif et == "STRATEGY_UPDATED":
            self._merge_updates(self.strategies, p, Strategy)
        elif et == "CANDIDATE_CREATED":
            self.candidates[p["id"]] = CandidateSolution.model_validate(p)
        elif et == "CANDIDATE_UPDATED":
            self._merge_updates(self.candidates, p, CandidateSolution)
        elif et == "PROPOSAL_CREATED":
            self.proposals[p["id"]] = OutcomeProposal.model_validate(p)
        elif et == "PROPOSAL_UPDATED":
            self._merge_updates(self.proposals, p, OutcomeProposal)
        elif et == "V2MOM_UPDATED":
            self.v2mom[V2MOM_ID] = V2MOM.model_validate(p)
        elif et == "CONVERSATION_CREATED":
            self.conversations[p["id"]] = Conversation.model_validate(p)
        elif et == "CONVERSATION_UPDATED":
            self._merge_updates(self.conversations, p, Conversation)
        elif et == "CONVERSATION_DELETED":
            self.conversations.pop(p["id"], None)
            for message_id in [
                message.id
                for message in self.messages.values()
                if message.conversation_id == p["id"]
            ]:
                self.messages.pop(message_id, None)
        elif et == "MESSAGE_CREATED":
            self.messages[p["id"]] = Message.model_validate(p)
        elif et == "BRIEF_SAVED":
            self.brief[BRIEF_ID] = Brief.model_validate(p)
        elif et == "OBSERVATION_CREATED":
            self.observations[p["id"]] = Observation.model_validate(p)
        elif et == "OBSERVATION_UPDATED":
            self._merge_updates(self.observations, p, Observation)
        elif et == "OBSERVATION_DELETED":
            self.observations.pop(p["id"], None)
        elif et == "STUDY_CREATED":
            self.studies[p["id"]] = Study.model_validate(p)
        elif et == "STUDY_UPDATED":
            self._merge_updates(self.studies, p, Study)
        elif et == "STUDY_USAGE_RECORDED":
            self.study_usage[p["id"]] = StudyUsage.model_validate(p)
        elif et == "LINK_CREATED":
            self.links[p["id"]] = Link.model_validate(p)
        elif et == "LINK_DELETED":
            self.links.pop(p["id"], None)
        elif et == "THEME_CREATED":
            self.themes[p["id"]] = Theme.model_validate(p)
        elif et == "THEME_UPDATED":
            self._merge_updates(self.themes, p, Theme)
        elif et == "THEME_DELETED":
            self.themes.pop(p["id"], None)
            for child_id in p.get("reparented", []):
                child = self.themes.get(child_id)
                if child is not None:
                    self.themes[child_id] = child.model_copy(
                        update={"parent_id": p.get("parent_id")}
                    )
            for stripped in list(self.outcomes.values()):
                if p["id"] in stripped.theme_ids:
                    self.outcomes[stripped.id] = stripped.model_copy(
                        update={"theme_ids": [t for t in stripped.theme_ids if t != p["id"]]}
                    )
        elif et == "THEME_MEMBERSHIP_CHANGED":
            member = self.outcomes.get(p["outcome_id"])
            if member is not None:
                remaining = [t for t in member.theme_ids if t not in p.get("removed", [])]
                for theme_id in p.get("added", []):
                    if theme_id not in remaining:
                        remaining.append(theme_id)
                self.outcomes[member.id] = member.model_copy(update={"theme_ids": remaining})
        elif et in _IGNORED_EVENT_TYPES:
            pass
        else:
            # Forward compatibility: an older binary opening a newer store
            # skips event types it does not know (pinned semantics) -- but
            # never silently: warn once per type per instance so the skip
            # is visible in logs instead of masquerading as a clean replay.
            if et not in self._warned_unknown_event_types:
                self._warned_unknown_event_types.add(et)
                log.warning(
                    "ignoring unknown event type %r (event id=%s); "
                    "the store may be ahead of this version",
                    et,
                    ev["id"],
                )
        self._last_event_id = max(self._last_event_id, ev["id"])
        if et not in _NON_INPUT_EVENT_TYPES:
            self._last_input_event_id = max(self._last_input_event_id, ev["id"])

    def _cascade_decisions(self) -> None:
        """Drop decisions whose subject is gone, and their bets and measurements.

        A decision names an outcome as its subject; when that outcome is deleted
        the decision (and everything measured against it) no longer has a
        referent, so it is removed with it rather than left dangling.
        """
        orphaned = [
            k for k, d in self.decision_records.items() if d.subject_id not in self.outcomes
        ]
        for decision_id in orphaned:
            del self.decision_records[decision_id]
        for key in [
            k for k, b in self.bet_records.items() if b.decision_id not in self.decision_records
        ]:
            del self.bet_records[key]
        for key in [k for k, m in self.measurements.items() if m.bet_id not in self.bet_records]:
            del self.measurements[key]

    def _drop_orphan_survey_input_sets(self) -> None:
        """Drop retained inputs whose outcome no longer exists.

        Deleting a job or step removes its outcomes; the paired inputs those
        outcomes were bootstrapped from must go with them rather than outliving
        their outcome as an orphan set.
        """
        for outcome_id in [k for k in self.survey_input_sets if k not in self.outcomes]:
            del self.survey_input_sets[outcome_id]

    def _drop_orphan_alternative_links(self) -> None:
        """Drop links whose outcome or alternative no longer exists."""
        for key in [
            k
            for k in self.alternative_links
            if k[0] not in self.outcomes or k[1] not in self.alternatives
        ]:
            del self.alternative_links[key]

    def _validate_update(self, model: type[BaseModel], current: dict[str, Any]) -> Any:
        """Validate a merged update, raising the domain error callers can report."""
        return validate_model_update(model, current)

    def _drop_links_for_ids(self, deleted_endpoints: set[tuple[EntityType, str]]) -> None:
        """Remove every link touching a deleted typed entity endpoint (#1420).

        Matching both ``EntityType`` and ID avoids dropping an unrelated link
        whose entity of a different type happens to share the same caller-chosen ID.
        """
        if not deleted_endpoints:
            return
        for key in [
            k
            for k, link in self.links.items()
            if (link.source_type, link.source_id) in deleted_endpoints
            or (link.target_type, link.target_id) in deleted_endpoints
        ]:
            del self.links[key]

    def _warn_merge_drop(self, model: type[BaseModel], entity_id: Any, reason: str) -> None:
        key = (model.__name__, str(entity_id), reason)
        if key in self._warned_merge_drops:
            return
        self._warned_merge_drops.add(key)
        log.warning("dropping replayed %s update for %s: %s", model.__name__, entity_id, reason)

    def _merge_updates(self, entities: dict[str, Any], p: dict, model: type[BaseModel]) -> None:
        entity = entities.get(p["id"])
        if entity is None:
            self._warn_merge_drop(model, p["id"], "missing entity")
            return
        current = entity.model_dump(mode="json", exclude_unset=True)
        current.update(p.get("updates", {}))
        current["id"] = p["id"]
        try:
            entities[p["id"]] = self._validate_update(model, current)
        except OdiValidationError as exc:
            # Replay must converge, not crash on one bad historical event --
            # but the drop must be visible: log and snapshot disagreeing is
            # exactly what an operator needs to see. _validate_update names
            # where it failed, never the rejected values (they can carry
            # statement text).
            prefix = f"invalid {model.__name__} update: "
            reason = str(exc).removeprefix(prefix)
            self._warn_merge_drop(model, p["id"], reason or "failed validation")

    def last_event_id(self) -> int:
        """Rowid of the event most recently applied, 0 before any write."""
        with self._lock:
            self._sync()
            return self._last_event_id

    def last_input_event_id(self) -> int:
        """Rowid of the most recent event that is an input to derivation.

        Segments and strategies are derived *from* the store, so their own
        writes are not inputs a later derivation would read. Leaving them out of
        the revision lets a freshly derived artifact read as current while a
        later outcome rescore makes it stale.
        """
        with self._lock:
            self._sync()
            return self._last_input_event_id

    def add_job(self, job: Job) -> Job:
        with self._lock:
            self.store.append(
                "JOB_CREATED",
                job.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return job

    def list_jobs(self, limit: int | None = None, offset: int = 0) -> list[Job]:
        with self._lock:
            self._sync()
            return page(list(self.jobs.values()), limit, offset)

    def get_job(self, job_id: str) -> Job | None:
        with self._lock:
            self._sync()
            return self.jobs.get(job_id)

    def update_job(self, job_id: str, updates: dict) -> Job | None:
        with self._lock:
            self._sync()
            job = self.jobs.get(job_id)
            if not job:
                return None
            current = job.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = job_id
            new_job = self._validate_update(type(job), current)
            self.store.append(
                "JOB_UPDATED",
                {"id": job_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_job

    def delete_job(self, job_id: str) -> bool:
        with self._lock:
            self._sync()
            if job_id not in self.jobs:
                return False
            self.store.append(
                "JOB_DELETED",
                {"id": job_id},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def add_step(self, step: Step) -> Step:
        with self._lock:
            self.store.append(
                "STEP_CREATED",
                step.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return step

    def get_step(self, step_id: str) -> Step | None:
        with self._lock:
            self._sync()
            return self.steps.get(step_id)

    def get_steps_for_job(
        self, job_id: str, limit: int | None = None, offset: int = 0
    ) -> list[Step]:
        with self._lock:
            self._sync()
            steps = [s for s in self.steps.values() if s.job_id == job_id]
            return page(steps, limit, offset)

    def update_step(self, step_id: str, updates: dict) -> Step | None:
        with self._lock:
            self._sync()
            step = self.steps.get(step_id)
            if not step:
                return None
            current = step.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = step_id
            new_step = self._validate_update(type(step), current)
            self.store.append(
                "STEP_UPDATED",
                {"id": step_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_step

    def delete_step(self, step_id: str) -> bool:
        with self._lock:
            self._sync()
            if step_id not in self.steps:
                return False
            self.store.append(
                "STEP_DELETED",
                {"id": step_id},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def list_steps(self, limit: int | None = None, offset: int = 0) -> list[Step]:
        with self._lock:
            self._sync()
            return page(list(self.steps.values()), limit, offset)

    def add_proposal(self, proposal: OutcomeProposal) -> OutcomeProposal:
        with self._lock:
            self.store.append(
                "PROPOSAL_CREATED",
                proposal.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return proposal

    def get_proposal(self, proposal_id: str) -> OutcomeProposal | None:
        with self._lock:
            self._sync()
            return self.proposals.get(proposal_id)

    def list_proposals(self, status: ProposalStatus | None = None) -> list[OutcomeProposal]:
        with self._lock:
            self._sync()
            props = list(self.proposals.values())
            if status is not None:
                props = [p for p in props if p.status == status]
            return props

    def update_proposal(self, proposal_id: str, updates: dict) -> OutcomeProposal | None:
        with self._lock:
            self._sync()
            proposal = self.proposals.get(proposal_id)
            if not proposal:
                return None
            current = proposal.model_dump(mode="json", exclude_unset=True)
            current.update(updates)
            current["id"] = proposal_id
            new_proposal = self._validate_update(OutcomeProposal, current)
            self.store.append(
                "PROPOSAL_UPDATED",
                {"id": proposal_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_proposal

    def add_outcome(self, outcome: Outcome) -> Outcome:
        with self._lock:
            self.store.append(
                "OUTCOME_CREATED",
                outcome.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return outcome

    def get_outcome(self, outcome_id: str) -> Outcome | None:
        with self._lock:
            self._sync()
            return self.outcomes.get(outcome_id)

    def get_outcomes(
        self,
        job_id: str,
        step_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
        sort: str = "opportunity_score",
    ) -> list[Outcome]:
        with self._lock:
            self._sync()
            outs = [o for o in self.outcomes.values() if o.job_id == job_id]
            if step_id is not None:
                outs = [o for o in outs if o.step_id == step_id]
            return page(sort_outcomes(outs, sort), limit, offset)

    def update_outcome(self, outcome_id: str, updates: dict) -> Outcome | None:
        with self._lock:
            self._sync()
            outcome = self.outcomes.get(outcome_id)
            if not outcome:
                return None
            current = outcome.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = outcome_id
            new_outcome = self._validate_update(type(outcome), current)
            self.store.append(
                "OUTCOME_UPDATED",
                {"id": outcome_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_outcome

    def delete_outcome(self, outcome_id: str) -> bool:
        with self._lock:
            self._sync()
            if outcome_id not in self.outcomes:
                return False
            self.store.append(
                "OUTCOME_DELETED",
                {"id": outcome_id},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def add_customer_outcome(self, co: CustomerOutcome) -> CustomerOutcome:
        with self._lock:
            self.store.append(
                "CUSTOMER_OUTCOME_CREATED",
                co.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return co

    def get_customer_outcome(self, outcome_id: str) -> CustomerOutcome | None:
        with self._lock:
            self._sync()
            return self.customer_outcomes.get(outcome_id)

    def list_customer_outcomes(
        self,
        job_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[CustomerOutcome]:
        with self._lock:
            self._sync()
            if job_id is None:
                items = list(self.customer_outcomes.values())
            else:
                items = [co for co in self.customer_outcomes.values() if co.job_id == job_id]
            return page(items, limit, offset)

    def update_customer_outcome(
        self, outcome_id: str, updates: dict[str, Any]
    ) -> CustomerOutcome | None:
        with self._lock:
            self._sync()
            co = self.customer_outcomes.get(outcome_id)
            if not co:
                return None
            current = co.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = outcome_id
            new_co = self._validate_update(type(co), current)
            self.store.append(
                "CUSTOMER_OUTCOME_UPDATED",
                {"id": outcome_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_co

    def add_evidence(self, evidence: Evidence) -> Evidence:
        with self._lock:
            self.store.append(
                "EVIDENCE_CREATED",
                evidence.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return evidence

    def get_evidence(self, evidence_id: str) -> Evidence | None:
        with self._lock:
            self._sync()
            return self.evidence.get(evidence_id)

    def list_evidence(
        self,
        job_id: str | None = None,
        step_id: str | None = None,
        outcome_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Evidence]:
        with self._lock:
            self._sync()
            items = list(self.evidence.values())
            if job_id is not None:
                items = [item for item in items if item.job_id == job_id]
            if step_id is not None:
                items = [item for item in items if item.step_id == step_id]
            if outcome_id is not None:
                items = [item for item in items if item.outcome_id == outcome_id]
            return page(items, limit, offset)

    def delete_evidence(self, evidence_id: str) -> bool:
        with self._lock:
            self._sync()
            if evidence_id not in self.evidence:
                return False
            self.store.append(
                "EVIDENCE_DELETED",
                {"id": evidence_id},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def get_evidence_by_fingerprint(
        self,
        source_kind: str,
        source_name: str,
        name: str,
        content: str,
        url: str | None,
        raw: dict[str, Any] | None,
    ) -> Evidence | None:
        with self._lock:
            self._sync()
            fingerprint = compute_evidence_fingerprint(
                source_kind, source_name, name, content, url, raw
            )
            for existing in self.evidence.values():
                if (
                    compute_evidence_fingerprint(
                        existing.source_kind,
                        existing.source_name,
                        existing.name,
                        existing.content,
                        existing.url,
                        existing.raw,
                    )
                    == fingerprint
                ):
                    return existing
            return None

    def update_evidence(self, evidence_id: str, updates: dict[str, Any]) -> Evidence | None:
        with self._lock:
            self._sync()
            evidence = self.evidence.get(evidence_id)
            if not evidence:
                return None
            current = evidence.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = evidence_id
            new_evidence = self._validate_update(type(evidence), current)
            self.store.append(
                "EVIDENCE_UPDATED",
                {"id": evidence_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_evidence

    def add_score_snapshot(self, snapshot: ScoreSnapshot) -> ScoreSnapshot:
        with self._lock:
            self.store.append(
                "SCORE_SNAPSHOT_RECORDED",
                snapshot.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return snapshot

    def list_score_snapshots(self, outcome_id: str | None = None) -> list[ScoreSnapshot]:
        with self._lock:
            self._sync()
            if outcome_id is None:
                return list(self.score_snapshots)
            return [s for s in self.score_snapshots if s.outcome_id == outcome_id]

    def add_survey_input_set(self, input_set: SurveyInputSet) -> SurveyInputSet:
        with self._lock:
            self._sync()
            outcome = self.outcomes.get(input_set.outcome_id)
            if outcome is None:
                raise OdiValidationError(
                    f"cannot retain inputs for unknown outcome {input_set.outcome_id!r}"
                )
            if outcome.job_id != input_set.job_id:
                raise OdiValidationError(
                    "a retained input set must belong to the outcome's own job; "
                    f"outcome job {outcome.job_id!r} != input set job {input_set.job_id!r}"
                )
            self.store.append(
                "SURVEY_INPUTS_RETAINED",
                input_set.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return input_set

    def get_survey_input_set(self, outcome_id: str) -> SurveyInputSet | None:
        with self._lock:
            self._sync()
            return self.survey_input_sets.get(outcome_id)

    def delete_survey_input_set(self, outcome_id: str) -> bool:
        with self._lock:
            self._sync()
            if outcome_id not in self.survey_input_sets:
                return False
            self.store.append(
                "SURVEY_INPUTS_DELETED",
                {"outcome_id": outcome_id},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def delete_customer_outcome(self, outcome_id: str) -> bool:
        with self._lock:
            self._sync()
            if outcome_id in self.customer_outcomes:
                self.store.append(
                    "CUSTOMER_OUTCOME_DELETED",
                    {"id": outcome_id},
                    workspace_id=self._workspace_id,
                    device_id=self._device_id,
                )
                self._sync()
                return True
            return False

    def add_decision(self, decision: Decision) -> Decision:
        with self._lock:
            self.store.append(
                "DECISION_RECORDED",
                decision.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return decision

    def get_decision(self, decision_id: str) -> Decision | None:
        with self._lock:
            self._sync()
            return self.decisions.get(decision_id)

    def list_decisions(
        self, job_id: str, limit: int | None = None, offset: int = 0
    ) -> list[Decision]:
        with self._lock:
            self._sync()
            items = [d for d in self.decisions.values() if d.job_id == job_id]
            items.sort(key=lambda d: (parse_iso_timestamp(d.decided_at), d.id))
            return page(items, limit, offset)

    def update_decision(self, decision_id: str, updates: dict) -> Decision | None:
        with self._lock:
            self._sync()
            decision = self.decisions.get(decision_id)
            if not decision:
                return None
            current = decision.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = decision_id
            new_decision = self._validate_update(type(decision), current)
            self.store.append(
                "DECISION_UPDATED",
                {"id": decision_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_decision

    def add_bet(self, bet: Bet) -> Bet:
        with self._lock:
            self.store.append(
                "BET_RECORDED",
                bet.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return bet

    def get_bet(self, bet_id: str) -> Bet | None:
        with self._lock:
            self._sync()
            return self.bets.get(bet_id)

    def list_bets(
        self,
        job_id: str | None = None,
        decision_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Bet]:
        with self._lock:
            self._sync()
            items = list(self.bets.values())
            if job_id is not None:
                decision_ids = {d.id for d in self.decisions.values() if d.job_id == job_id}
                items = [b for b in items if b.decision_id in decision_ids]
            if decision_id is not None:
                items = [b for b in items if b.decision_id == decision_id]
            return page(items, limit, offset)

    def update_bet(self, bet_id: str, updates: dict) -> Bet | None:
        with self._lock:
            self._sync()
            bet = self.bets.get(bet_id)
            if not bet:
                return None
            current = bet.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = bet_id
            new_bet = self._validate_update(type(bet), current)
            self.store.append(
                "BET_UPDATED",
                {"id": bet_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_bet

    def delete_segment(self, segment_id: str) -> bool:
        with self._lock:
            self._sync()
            if segment_id not in self.segments:
                return False
            self.store.append(
                "SEGMENT_DELETED",
                {"id": segment_id},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def add_extracted_candidate(self, candidate: ExtractedCandidate) -> ExtractedCandidate:
        with self._lock:
            self.store.append(
                "EXTRACTED_CANDIDATE_CREATED",
                candidate.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return candidate

    def add_alternative(self, alternative: Alternative) -> Alternative:
        with self._lock:
            self.store.append(
                "ALTERNATIVE_CREATED",
                alternative.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return alternative

    def get_extracted_candidate(self, candidate_id: str) -> ExtractedCandidate | None:
        with self._lock:
            self._sync()
            return self.extracted_candidates.get(candidate_id)

    def list_extracted_candidates(
        self,
        quote_id: str | None = None,
        job_id: str | None = None,
        status: CandidateStatus | None = None,
        limit: int | None = None,
        offset: int = 0,
        interview_id: str | None = None,
    ) -> list[ExtractedCandidate]:
        with self._lock:
            self._sync()
            items = list(self.extracted_candidates.values())
            if quote_id is not None:
                items = [c for c in items if c.quote_id == quote_id]
            if job_id is not None:
                items = [c for c in items if c.job_id == job_id]
            if interview_id is not None:
                items = [c for c in items if c.interview_id == interview_id]
            if status is not None:
                items = [c for c in items if c.status is status]
            return page(items, limit, offset)

    def update_extracted_candidate(
        self, candidate_id: str, updates: dict
    ) -> ExtractedCandidate | None:
        with self._lock:
            self._sync()
            candidate = self.extracted_candidates.get(candidate_id)
            if not candidate:
                return None
            # Full dump so the generated id is preserved, never regenerated.
            current = candidate.model_dump()
            current.update(updates)
            current["id"] = candidate_id
            new_candidate = self._validate_update(type(candidate), current)
            self.store.append(
                "EXTRACTED_CANDIDATE_UPDATED",
                {"id": candidate_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_candidate

    def update_extracted_candidate_if_status(
        self,
        candidate_id: str,
        expected_status: CandidateStatus,
        updates: dict,
    ) -> ExtractedCandidate | None:
        with self._lock:
            # BEGIN IMMEDIATE serializes the read-decide-append sequence
            # across connections: a second decider syncs only after this
            # flip is durable, so it observes the decided status.
            with self.store.write_transaction():
                self._sync()
                candidate = self.extracted_candidates.get(candidate_id)
                if candidate is None or candidate.status is not expected_status:
                    return None
                # Full dump so the generated id is preserved, never regenerated.
                current = candidate.model_dump()
                current.update(updates)
                current["id"] = candidate_id
                new_candidate = self._validate_update(type(candidate), current)
                self.store.append(
                    "EXTRACTED_CANDIDATE_UPDATED",
                    {"id": candidate_id, "updates": updates},
                    workspace_id=self._workspace_id,
                    device_id=self._device_id,
                )
                self._sync()
                return new_candidate

    def get_alternative(self, alternative_id: str) -> Alternative | None:
        with self._lock:
            self._sync()
            return self.alternatives.get(alternative_id)

    def list_alternatives(
        self, job_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[Alternative]:
        with self._lock:
            self._sync()
            if job_id is None:
                items = list(self.alternatives.values())
            else:
                items = [a for a in self.alternatives.values() if a.job_id == job_id]
            return page(items, limit, offset)

    def delete_alternative(self, alternative_id: str) -> bool:
        with self._lock:
            self._sync()
            if alternative_id not in self.alternatives:
                return False
            self.store.append(
                "ALTERNATIVE_DELETED",
                {"id": alternative_id},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def link_alternative(self, link: AlternativeLink) -> AlternativeLink:
        with self._lock:
            self.store.append(
                "ALTERNATIVE_LINKED",
                link.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return link

    def get_alternative_link(self, outcome_id: str, alternative_id: str) -> AlternativeLink | None:
        with self._lock:
            self._sync()
            return self.alternative_links.get((outcome_id, alternative_id))

    def list_alternative_links(
        self,
        outcome_id: str | None = None,
        alternative_id: str | None = None,
        job_id: str | None = None,
    ) -> list[AlternativeLink]:
        with self._lock:
            self._sync()
            items = list(self.alternative_links.values())
            if outcome_id is not None:
                items = [link for link in items if link.outcome_id == outcome_id]
            if alternative_id is not None:
                items = [link for link in items if link.alternative_id == alternative_id]
            if job_id is not None:
                items = [
                    link
                    for link in items
                    if (alternative := self.alternatives.get(link.alternative_id)) is not None
                    and alternative.job_id == job_id
                ]
            return items

    def unlink_alternative(self, outcome_id: str, alternative_id: str) -> bool:
        with self._lock:
            self._sync()
            if (outcome_id, alternative_id) not in self.alternative_links:
                return False
            self.store.append(
                "ALTERNATIVE_UNLINKED",
                {"outcome_id": outcome_id, "alternative_id": alternative_id},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def add_decision_record(self, decision: DecisionRecord) -> DecisionRecord:
        with self._lock:
            self.store.append(
                "DECISION_CREATED",
                decision.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return decision

    def get_decision_record(self, decision_id: str) -> DecisionRecord | None:
        with self._lock:
            self._sync()
            return self.decision_records.get(decision_id)

    def list_decision_records(
        self, subject_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[DecisionRecord]:
        with self._lock:
            self._sync()
            items = list(self.decision_records.values())
            if subject_id is not None:
                items = [d for d in items if d.subject_id == subject_id]
            return page(items, limit, offset)

    def add_bet_record(self, bet: BetRecord) -> BetRecord:
        with self._lock:
            self.store.append(
                "BET_CREATED",
                bet.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return bet

    def get_bet_record(self, bet_id: str) -> BetRecord | None:
        with self._lock:
            self._sync()
            return self.bet_records.get(bet_id)

    def list_bet_records(
        self, decision_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[BetRecord]:
        with self._lock:
            self._sync()
            items = list(self.bet_records.values())
            if decision_id is not None:
                items = [b for b in items if b.decision_id == decision_id]
            return page(items, limit, offset)

    def add_measurement(self, measurement: MeasurementRecord) -> MeasurementRecord:
        with self._lock:
            self.store.append(
                "MEASUREMENT_CREATED",
                measurement.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return measurement

    def get_measurement(self, measurement_id: str) -> MeasurementRecord | None:
        with self._lock:
            self._sync()
            return self.measurements.get(measurement_id)

    def list_measurements(
        self, bet_id: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[MeasurementRecord]:
        with self._lock:
            self._sync()
            items = list(self.measurements.values())
            if bet_id is not None:
                items = [m for m in items if m.bet_id == bet_id]
            return page(items, limit, offset)
            return True

    def add_signal(self, signal: Signal) -> Signal:
        with self._lock:
            self.store.append(
                "SIGNAL_CREATED",
                signal.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return signal

    def get_signal(self, signal_id: str) -> Signal | None:
        with self._lock:
            self._sync()
            return self.signals.get(signal_id)

    def list_signals(
        self,
        unread_only: bool = False,
        limit: int = 50,
        subject_kind: str | None = None,
        subject_ids: list[str] | None = None,
    ) -> list[Signal]:
        with self._lock:
            self._sync()
            # Filter before the page, so a subject read is a page of that
            # subject's history and not a page of the feed it may fall outside.
            items = signals_about(
                list(self.signals.values()),
                subject_kind=subject_kind,
                subject_ids=subject_ids,
            )
            items = unread_signals(items) if unread_only else rank_signals(items)
            return page(items, limit)

    def mark_signal_read(self, signal_id: str) -> Signal | None:
        return self._stamp_signal(signal_id, "SIGNAL_READ", "read_at")

    def dismiss_signal(self, signal_id: str) -> Signal | None:
        return self._stamp_signal(signal_id, "SIGNAL_DISMISSED", "dismissed_at")

    def _stamp_signal(self, signal_id: str, event_type: str, field: str) -> Signal | None:
        with self._lock:
            self._sync()
            signal = self.signals.get(signal_id)
            if signal is None:
                return None
            if getattr(signal, field) is None:
                self.store.append(
                    event_type,
                    {"id": signal_id, "updates": {field: datetime.now(timezone.utc).isoformat()}},
                    workspace_id=self._workspace_id,
                    device_id=self._device_id,
                )
                self._sync()
                signal = self.signals[signal_id]
            return signal

    def count_unread_signals(self) -> int:
        with self._lock:
            self._sync()
            return len(unread_signals(list(self.signals.values())))

    def add_scheduled_work(self, work: ScheduledWork) -> ScheduledWork:
        with self._lock:
            self.store.append(
                "SCHEDULED_WORK_CREATED",
                work.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return work

    def get_scheduled_work(self, work_id: str) -> ScheduledWork | None:
        with self._lock:
            self._sync()
            return self.scheduled_work.get(work_id)

    def list_scheduled_work(
        self, job_id: str | None = None, status: str | None = None
    ) -> list[ScheduledWork]:
        with self._lock:
            self._sync()
            items = list(self.scheduled_work.values())
            if job_id is not None:
                items = [item for item in items if item.job_id == job_id]
            if status is not None:
                items = [item for item in items if item.status == status]
            return items

    def update_scheduled_work(self, work_id: str, updates: dict[str, Any]) -> ScheduledWork | None:
        with self._lock:
            self._sync()
            work = self.scheduled_work.get(work_id)
            if not work:
                return None
            current = work.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = work_id
            new_work = self._validate_update(type(work), current)
            self.store.append(
                "SCHEDULED_WORK_UPDATED",
                {"id": work_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_work

    def delete_scheduled_work(self, work_id: str) -> bool:
        with self._lock:
            self._sync()
            if work_id in self.scheduled_work:
                self.store.append(
                    "SCHEDULED_WORK_DELETED",
                    {"id": work_id},
                    workspace_id=self._workspace_id,
                    device_id=self._device_id,
                )
                self._sync()
                return True
            return False

    def add_briefing(self, briefing: Briefing) -> Briefing:
        with self._lock:
            self.store.append(
                "BRIEFING_WRITTEN",
                briefing.to_dict(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            #: A briefing is a derived event: record it durably and keep memory
            #: current without advancing the store's revision, so persisting a
            #: briefing cannot make existing derived records appear stale.
            self.briefings[briefing.run_id] = briefing
            return briefing

    def get_latest_briefing(self) -> Briefing | None:
        with self._lock:
            self._sync()
            if not self.briefings:
                return None
            return max(self.briefings.values(), key=lambda item: item.created_at)

    def list_briefings(self) -> list[Briefing]:
        with self._lock:
            self._sync()
            return sorted(self.briefings.values(), key=lambda item: item.created_at)

    def add_segment(self, segment: Segment) -> Segment:
        with self._lock:
            self.store.append(
                "SEGMENT_CREATED",
                segment.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return segment

    def get_segment(self, segment_id: str) -> Segment | None:
        with self._lock:
            self._sync()
            return self.segments.get(segment_id)

    def list_segments(self, job_id: str | None = None) -> list[Segment]:
        with self._lock:
            self._sync()
            items = list(self.segments.values())
            if job_id is not None:
                items = [segment for segment in items if segment.job_id == job_id]
            return items

    def update_segment(self, segment_id: str, updates: dict[str, Any]) -> Segment | None:
        with self._lock:
            self._sync()
            segment = self.segments.get(segment_id)
            if segment is None:
                return None
            current = segment.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = segment_id
            new_segment = self._validate_update(type(segment), current)
            self.store.append(
                "SEGMENT_UPDATED",
                {"id": segment_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_segment

    def add_conversation(self, conversation: Conversation) -> Conversation:
        with self._lock:
            scoped = conversation.model_copy(
                update={"workspace_id": self._workspace_id, "device_id": self._device_id}
            )
            self.store.append(
                "CONVERSATION_CREATED",
                scoped.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return scoped

    def get_conversation(self, conversation_id: str) -> Conversation | None:
        with self._lock:
            self._sync()
            return self.conversations.get(conversation_id)

    def list_conversations(self, limit: int | None = None, offset: int = 0) -> list[Conversation]:
        with self._lock:
            self._sync()
            items = sorted(
                self.conversations.values(), key=lambda item: item.updated_at, reverse=True
            )
            return page(items, limit, offset)

    def update_conversation(self, conversation_id: str, updates: dict) -> Conversation | None:
        with self._lock:
            self._sync()
            conversation = self.conversations.get(conversation_id)
            if conversation is None:
                return None
            current = conversation.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = conversation_id
            self._validate_update(Conversation, current)
            self.store.append(
                "CONVERSATION_UPDATED",
                {"id": conversation_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return self.conversations.get(conversation_id)

    def delete_conversation(self, conversation_id: str) -> bool:
        with self._lock:
            self._sync()
            if conversation_id not in self.conversations:
                return False
            self.store.append(
                "CONVERSATION_DELETED",
                {"id": conversation_id},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def add_message(self, message: Message) -> Message:
        with self._lock:
            scoped = message.model_copy(update={"workspace_id": self._workspace_id})
            self.store.append(
                "MESSAGE_CREATED",
                scoped.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return scoped

    def list_messages(
        self, conversation_id: str, limit: int | None = None, before: str | None = None
    ) -> list[Message]:
        if limit is not None and limit < 0:
            raise ValueError("limit must be >= 0")
        with self._lock:
            self._sync()
            items = [
                message
                for message in self.messages.values()
                if message.conversation_id == conversation_id
            ]
            if before is not None:
                ids = [message.id for message in items]
                if before not in ids:
                    raise ValueError(f"unknown message: {before}")
                items = items[: ids.index(before)]
            if limit is not None:
                items = items[-limit:] if limit else []
            return items

    def save_brief(self, brief: Brief) -> Brief:
        with self._lock:
            self.store.append(
                "BRIEF_SAVED",
                brief.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return brief

    def get_brief(self) -> Brief | None:
        with self._lock:
            self._sync()
            return self.brief.get(BRIEF_ID)

    def add_observation(self, observation: Observation) -> Observation:
        with self._lock:
            scoped = observation.model_copy(update={"workspace_id": self._workspace_id})
            self.store.append(
                "OBSERVATION_CREATED",
                scoped.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return scoped

    def get_observation(self, observation_id: str) -> Observation | None:
        with self._lock:
            self._sync()
            return self.observations.get(observation_id)

    def list_observations(
        self, status: str | None = None, limit: int | None = None, offset: int = 0
    ) -> list[Observation]:
        with self._lock:
            self._sync()
            items = sorted(
                self.observations.values(),
                key=lambda item: item.created_at,
                reverse=True,
            )
            if status is not None:
                items = [item for item in items if item.status == status]
            return page(items, limit, offset)

    def update_observation(self, observation_id: str, updates: dict) -> Observation | None:
        with self._lock:
            self._sync()
            observation = self.observations.get(observation_id)
            if observation is None:
                return None
            current = observation.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = observation_id
            self._validate_update(Observation, current)
            self.store.append(
                "OBSERVATION_UPDATED",
                {"id": observation_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return self.observations.get(observation_id)

    def delete_observation(self, observation_id: str) -> bool:
        with self._lock:
            self._sync()
            if observation_id not in self.observations:
                return False
            self.store.append(
                "OBSERVATION_DELETED",
                {"id": observation_id},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def add_study(self, study: Study) -> Study:
        with self._lock:
            self.store.append(
                "STUDY_CREATED",
                study.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return study

    def get_study(self, study_id: str) -> Study | None:
        with self._lock:
            self._sync()
            return self.studies.get(study_id)

    def list_studies(self, job_id: str | None = None) -> list[Study]:
        with self._lock:
            self._sync()
            items = list(self.studies.values())
            if job_id is not None:
                items = [study for study in items if study.job_id == job_id]
            return items

    def update_study(self, study_id: str, updates: dict[str, Any]) -> Study | None:
        with self._lock:
            self._sync()
            study = self.studies.get(study_id)
            if study is None:
                return None
            current = study.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = study_id
            new_study = self._validate_update(type(study), current)
            self.store.append(
                "STUDY_UPDATED",
                {"id": study_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_study

    def add_study_usage(self, usage: StudyUsage) -> StudyUsage:
        with self._lock:
            self.store.append(
                "STUDY_USAGE_RECORDED",
                usage.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return usage

    def list_study_usage(self, study_id: str) -> list[StudyUsage]:
        with self._lock:
            self._sync()
            items = [item for item in self.study_usage.values() if item.study_id == study_id]
            return sorted(items, key=lambda item: (item.created_at, item.id))

    def add_link(self, link: Link) -> Link:
        with self._lock:
            # The snapshot read, the duplicate check, and the append share one
            # write lock: two connections must not both pass the check before
            # either event is durable.
            with self.store.write_transaction():
                self._sync()
                identity = link_identity(link)
                if any(link_identity(existing) == identity for existing in self.links.values()):
                    raise ConflictError(
                        f"A {link.relationship_type.value} link already connects "
                        f"{link.source_type}:{link.source_id} to "
                        f"{link.target_type}:{link.target_id}."
                    )
                self.store.append(
                    "LINK_CREATED",
                    link.model_dump(mode="json"),
                    workspace_id=self._workspace_id,
                    device_id=self._device_id,
                )
                self._sync()
                return link

    def get_link(self, link_id: str) -> Link | None:
        with self._lock:
            self._sync()
            return self.links.get(link_id)

    def list_links(
        self,
        source_type: str | None = None,
        source_id: str | None = None,
        target_type: str | None = None,
        target_id: str | None = None,
        relationship_type: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Link]:
        with self._lock:
            self._sync()
            items = [
                link
                for link in self.links.values()
                if (source_type is None or link.source_type == source_type)
                and (source_id is None or link.source_id == source_id)
                and (target_type is None or link.target_type == target_type)
                and (target_id is None or link.target_id == target_id)
                and (relationship_type is None or link.relationship_type.value == relationship_type)
            ]
            return page(items, limit, offset)

    def remove_link(self, link_id: str) -> bool:
        with self._lock:
            self._sync()
            if link_id not in self.links:
                return False
            self.store.append(
                "LINK_DELETED",
                {"id": link_id},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def add_theme(self, theme: Theme) -> Theme:
        with self._lock:
            self.store.append(
                "THEME_CREATED",
                theme.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return theme

    def get_theme(self, theme_id: str) -> Theme | None:
        with self._lock:
            self._sync()
            return self.themes.get(theme_id)

    def list_themes(self, job_id: str | None = None) -> list[Theme]:
        with self._lock:
            self._sync()
            items = list(self.themes.values())
            if job_id is not None:
                items = [theme for theme in items if theme.job_id in (job_id, None)]
            return items

    def update_theme(self, theme_id: str, updates: dict[str, Any]) -> Theme | None:
        with self._lock:
            self._sync()
            theme = self.themes.get(theme_id)
            if theme is None:
                return None
            current = theme.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = theme_id
            new_theme = self._validate_update(type(theme), current)
            self.store.append(
                "THEME_UPDATED",
                {"id": theme_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_theme

    def delete_theme(self, theme_id: str) -> bool:
        with self._lock:
            self._sync()
            theme = self.themes.get(theme_id)
            if theme is None:
                return False
            reparented = [child.id for child in self.themes.values() if child.parent_id == theme_id]
            self.store.append(
                "THEME_DELETED",
                {"id": theme_id, "parent_id": theme.parent_id, "reparented": reparented},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return True

    def change_theme_membership(
        self, outcome_id: str, added: list[str], removed: list[str]
    ) -> Outcome | None:
        with self._lock:
            self._sync()
            outcome = self.outcomes.get(outcome_id)
            if outcome is None:
                return None
            current = [t for t in outcome.theme_ids if t not in removed]
            for theme_id in added:
                if theme_id not in current:
                    current.append(theme_id)
            self.store.append(
                "THEME_MEMBERSHIP_CHANGED",
                {"outcome_id": outcome_id, "added": added, "removed": removed},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return self.outcomes[outcome_id]

    def add_strategy(self, strategy: Strategy) -> Strategy:
        with self._lock:
            self.store.append(
                "STRATEGY_CREATED",
                strategy.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return strategy

    def get_strategy(self, strategy_id: str) -> Strategy | None:
        with self._lock:
            self._sync()
            return self.strategies.get(strategy_id)

    def list_strategies(self, segment_id: str | None = None) -> list[Strategy]:
        with self._lock:
            self._sync()
            items = list(self.strategies.values())
            if segment_id is not None:
                items = [strategy for strategy in items if strategy.segment_id == segment_id]
            return items

    def update_strategy(self, strategy_id: str, updates: dict[str, Any]) -> Strategy | None:
        with self._lock:
            self._sync()
            strategy = self.strategies.get(strategy_id)
            if strategy is None:
                return None
            current = strategy.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = strategy_id
            new_strategy = self._validate_update(type(strategy), current)
            self.store.append(
                "STRATEGY_UPDATED",
                {"id": strategy_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_strategy

    def add_interview(self, interview: Interview) -> Interview:
        with self._lock:
            self.store.append(
                "INTERVIEW_CREATED",
                interview.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return interview

    def get_interview(self, interview_id: str) -> Interview | None:
        with self._lock:
            self._sync()
            return self.interviews.get(interview_id)

    def list_interviews(
        self,
        job_id: str | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[Interview]:
        with self._lock:
            self._sync()
            if job_id is None:
                items = list(self.interviews.values())
            else:
                items = [i for i in self.interviews.values() if i.job_id == job_id]
            return page(items, limit, offset)

    def update_interview(self, interview_id: str, updates: dict) -> Interview | None:
        with self._lock:
            self._sync()
            interview = self.interviews.get(interview_id)
            if not interview:
                return None
            current = interview.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = interview_id
            new_interview = self._validate_update(type(interview), current)
            self.store.append(
                "INTERVIEW_UPDATED",
                {"id": interview_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_interview

    def delete_interview(self, interview_id: str) -> list[str]:
        with self._lock:
            self._sync()
            if interview_id not in self.interviews:
                return []
            cascaded = [k for k, v in self.quotes.items() if v.interview_id == interview_id]
            cascaded_candidates = [
                c for c, v in self.outcome_candidates.items() if v.interview_id == interview_id
            ]
            # Evidence survives, but its quote pointer is nulled: record which
            # rows changed so replay reproduces the nulling, not just the delete.
            cascaded_evidence = [
                k for k, v in self.evidence.items() if v.raw.get("interview_id") == interview_id
            ]
            self.store.append(
                "INTERVIEW_DELETED",
                {
                    "id": interview_id,
                    "cascaded_quote_ids": cascaded,
                    "cascaded_candidate_ids": cascaded_candidates,
                    "cascaded_evidence_ids": cascaded_evidence,
                },
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return cascaded

    def add_quote(self, quote: InterviewQuote) -> InterviewQuote:
        with self._lock:
            self.store.append(
                "QUOTE_CREATED",
                quote.model_dump(),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return quote

    def get_quote(self, quote_id: str) -> InterviewQuote | None:
        with self._lock:
            self._sync()
            return self.quotes.get(quote_id)

    def list_quotes(self, interview_id: str) -> list[InterviewQuote]:
        with self._lock:
            self._sync()
            items = [q for q in self.quotes.values() if q.interview_id == interview_id]
            return sorted(items, key=lambda q: q.ordinal)

    def add_candidate(self, candidate: CandidateSolution) -> CandidateSolution:
        with self._lock:
            self.store.append(
                "CANDIDATE_CREATED",
                candidate.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return candidate

    def get_candidate(self, candidate_id: str) -> CandidateSolution | None:
        with self._lock:
            self._sync()
            return self.candidates.get(candidate_id)

    def list_candidates(self) -> list[CandidateSolution]:
        with self._lock:
            self._sync()
            return list(self.candidates.values())

    def update_candidate(
        self, candidate_id: str, updates: dict[str, Any]
    ) -> CandidateSolution | None:
        with self._lock:
            self._sync()
            candidate = self.candidates.get(candidate_id)
            if candidate is None:
                return None
            current = candidate.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = candidate_id
            new_candidate = self._validate_update(type(candidate), current)
            self.store.append(
                "CANDIDATE_UPDATED",
                {"id": candidate_id, "updates": updates},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_candidate

    def add_v2mom(self, v2mom: V2MOM) -> V2MOM:
        with self._lock:
            self.store.append(
                "V2MOM_UPDATED",
                v2mom.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return v2mom

    def get_v2mom(self) -> V2MOM | None:
        with self._lock:
            self._sync()
            return next(iter(self.v2mom.values()), None)

    def add_outcome_candidate(self, candidate: OutcomeCandidate) -> OutcomeCandidate:
        with self._lock:
            self.store.append(
                "OUTCOME_CANDIDATE_CREATED",
                candidate.model_dump(mode="json"),
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return candidate

    def get_outcome_candidate(self, candidate_id: str) -> OutcomeCandidate | None:
        with self._lock:
            self._sync()
            return self.outcome_candidates.get(candidate_id)

    def list_outcome_candidates(
        self,
        interview_id: str | None = None,
        status: CandidateStatus | None = None,
        limit: int | None = None,
        offset: int = 0,
    ) -> list[OutcomeCandidate]:
        with self._lock:
            self._sync()
            items = list(self.outcome_candidates.values())
            if interview_id is not None:
                items = [c for c in items if c.interview_id == interview_id]
            if status is not None:
                items = [c for c in items if c.status == status]
            return page(items, limit, offset)

    def update_outcome_candidate(self, candidate_id: str, updates: dict) -> OutcomeCandidate | None:
        with self._lock:
            self._sync()
            candidate = self.outcome_candidates.get(candidate_id)
            if not candidate:
                return None
            current = candidate.model_dump(exclude_unset=True)
            current.update(updates)
            current["id"] = candidate_id
            new_candidate = self._validate_update(type(candidate), current)
            serialised = {
                key: value.value if isinstance(value, CandidateStatus) else value
                for key, value in updates.items()
            }
            self.store.append(
                "OUTCOME_CANDIDATE_UPDATED",
                {"id": candidate_id, "updates": serialised},
                workspace_id=self._workspace_id,
                device_id=self._device_id,
            )
            self._sync()
            return new_candidate

    def delete_outcome_candidate(self, candidate_id: str) -> bool:
        with self._lock:
            self._sync()
            if candidate_id in self.outcome_candidates:
                self.store.append(
                    "OUTCOME_CANDIDATE_DELETED",
                    {"id": candidate_id},
                    workspace_id=self._workspace_id,
                    device_id=self._device_id,
                )
                self._sync()
                return True
            return False

    def clear(self) -> None:
        with self._lock:
            self.store.clear()
            self._load_snapshot()

    def reload(self) -> None:
        """Re‑load the local snapshot from the event store."""
        with self._lock:
            self._load_snapshot()

    @contextmanager
    def transaction(self) -> Iterator[None]:
        """Run a multi-event write as one atomic unit.

        The SQLite transaction is opened before the first append, so a failure
        anywhere in the block rolls back every event it wrote. The in-memory
        projection is re-read from the surviving log on failure, so a caller
        never sees rows the database no longer has. ``self._lock`` is re-entrant,
        so the repository methods called inside the block keep working.
        """
        with self._lock:
            try:
                with self.store.write_transaction():
                    yield
            except BaseException as exc:
                log.warning(
                    "sqlite transaction rolled back (%s)",
                    type(exc).__name__,
                )
                self._load_snapshot()
                raise

    def commit(self) -> None:
        """Flush any open transaction in the event store to disk."""
        with self._lock:
            self.store.commit()

    def checkpoint(self, mode: str = "TRUNCATE") -> None:
        """Fold the write-ahead log back into the database file."""
        with self._lock:
            self.store.checkpoint(mode)

    @property
    def integrity(self) -> str:
        """The boot check result: ``ok`` or ``deferred``."""
        return self.store.integrity.status

    def close(self) -> None:
        """Close the event store and let SQLite clean up its journal files."""
        with self._lock:
            self.store.close()

    def health(self) -> bool:
        """True when the SQLite connection answers a trivial query."""
        with self._lock:
            try:
                self.store.conn.execute("SELECT 1").fetchone()
            except sqlite3.Error:
                return False
            return True
