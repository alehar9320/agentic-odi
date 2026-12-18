import { useEffect, useMemo, useState } from "react";

import { asStudioError, fetchSignals, fetchStudies } from "../../api/studioApi";
import { formatOpportunityScore } from "../../lib/odi";
import { useStudio } from "../../state/StudioContext";
import type { Evidence, Outcome, Signal, StudioError, Study } from "../../types";
import { FailurePanel } from "../FailurePanel";
import { StudyComparison } from "./StudyComparison";

/** The most signals one subject's history read returns; the route's ceiling. */
const SUBJECT_SIGNAL_LIMIT = 1000;

/**
 * A read-only inspector for one study wave (#1147).
 *
 * A study is a named pass over a job; its outcomes are the rows whose
 * `study_id` names that wave, and its evidence is the records whose
 * `outcome_id` matches one of those outcomes. Everything here is read from
 * records the store already holds: a field the study does not carry renders as
 * "Not recorded", never as a zero or a guessed value.
 */

/** A stored score line: the value the record holds, or an explicit absence. */
function ScoreCell({ label, value }: { label: string; value: number | null | undefined }) {
  return (
    <div className="metric">
      <span className="metric__label">{label}</span>
      <span className="metric__value">{formatOpportunityScore(value)}</span>
    </div>
  );
}

/** A date the study carries, or an explicit "Not recorded" when it does not. */
function formatDate(value: string | null | undefined): string {
  if (!value) {
    return "Not recorded";
  }
  const time = new Date(value).getTime();
  if (Number.isNaN(time)) {
    return "Not recorded";
  }
  return new Date(time).toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
}

/**
 * One row in a study's activity timeline (#1148).
 *
 * A marker comes from a field the study itself carries (`opened_at`,
 * `closed_at`); a signal row is a record the store already holds whose subject
 * is one of this wave's outcomes or evidence linked to one of them. Nothing
 * here is synthesised: a missing `closed_at` is omitted, and a wave with no
 * matching signals says so rather than inventing an event.
 */
type TimelineEntry = {
  id: string;
  at: string;
  kind: "opened" | "closed" | "signal";
  label: string;
  detail?: string | null;
};

/** A stored timestamp's sort key; an unparseable one sorts last, never first. */
function timestampKey(iso: string): number {
  const time = new Date(iso).getTime();
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
}

/**
 * The selected study's timeline: its stored markers plus the signals whose
 * subject is one of its outcomes or evidence linked to one of those outcomes.
 * Ordered by stored timestamp, then id, so equal timestamps stay deterministic.
 */
function buildTimeline(
  study: Study,
  outcomes: Outcome[],
  evidence: Evidence[],
  signals: Signal[],
): TimelineEntry[] {
  const studyOutcomes = outcomes.filter((outcome) => outcome.study_id && outcome.study_id === study.id);
  const outcomeIds = new Set(studyOutcomes.map((outcome) => outcome.id).filter((id): id is string => Boolean(id)));
  const evidenceIds = new Set(
    evidence
      .filter((item) => item.outcome_id && outcomeIds.has(item.outcome_id))
      .map((item) => item.id),
  );

  const entries: TimelineEntry[] = [
    { id: `opened:${study.id}`, at: study.opened_at, kind: "opened", label: "Study opened" },
  ];
  if (study.closed_at) {
    entries.push({ id: `closed:${study.id}`, at: study.closed_at, kind: "closed", label: "Study closed" });
  }
  for (const signal of signals) {
    const namesOutcome =
      signal.subject_kind === "outcome" && signal.subject_id != null && outcomeIds.has(signal.subject_id);
    const namesEvidence =
      signal.subject_kind === "evidence" && signal.subject_id != null && evidenceIds.has(signal.subject_id);
    if (namesOutcome || namesEvidence) {
      entries.push({
        id: signal.id,
        at: signal.created_at,
        kind: "signal",
        label: signal.title,
        detail: signal.detail,
      });
    }
  }

  return entries.sort((a, b) => {
    const at = timestampKey(a.at);
    const bt = timestampKey(b.at);
    if (at !== bt) {
      return at - bt;
    }
    return a.id.localeCompare(b.id);
  });
}

function StudyTimeline({
  study,
  outcomes,
  evidence,
  signals,
  error,
}: {
  study: Study;
  outcomes: Outcome[];
  evidence: Evidence[];
  signals: Signal[];
  error: StudioError | null;
}) {
  const entries = useMemo(
    () => buildTimeline(study, outcomes, evidence, signals),
    [study, outcomes, evidence, signals],
  );
  const hasSignals = entries.some((entry) => entry.kind === "signal");

  return (
    <section className="study-timeline" aria-label={`Activity timeline for ${study.name}`}>
      <h3 className="study-timeline__title">Activity timeline</h3>
      {error ? <p className="empty-note">Signal history could not be read.</p> : null}
      <ol className="study-timeline__list">
        {entries.map((entry) => (
          <li key={entry.id} className={`study-timeline__item study-timeline__item--${entry.kind}`}>
            <time className="study-timeline__time" dateTime={entry.at}>
              {formatDate(entry.at)}
            </time>
            <span className="study-timeline__label">{entry.label}</span>
            {entry.detail ? <span className="study-timeline__detail">{entry.detail}</span> : null}
          </li>
        ))}
      </ol>
      {!error && !hasSignals ? (
        <p className="empty-note">No signal history recorded for this wave.</p>
      ) : null}
    </section>
  );
}

function StudyOutcome({
  outcome,
  evidence,
}: {
  outcome: Outcome;
  evidence: Evidence[];
}) {
  const linked = evidence.filter((item) => item.outcome_id && item.outcome_id === outcome.id);
  return (
    <li className="study-outcome">
      <p className="study-outcome__statement">{outcome.statement ?? "Untitled outcome"}</p>
      <div className="metrics" aria-label="Outcome scores">
        <ScoreCell label="Importance" value={outcome.importance} />
        <ScoreCell label="Satisfaction" value={outcome.satisfaction} />
        <ScoreCell label="Opportunity" value={outcome.opportunity_score} />
      </div>
      {linked.length === 0 ? (
        <p className="empty-note">No evidence recorded for this outcome.</p>
      ) : (
        <ul className="study-outcome__evidence" aria-label="Linked evidence">
          {linked.map((item) => (
            <li key={item.id}>
              <span className="study-outcome__evidence-name">{item.name ?? "Evidence"}</span>
              {item.content ? <span className="study-outcome__evidence-quote">{item.content}</span> : null}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function StudyDetail({
  study,
  outcomes,
  evidence,
  signals,
  signalsError,
}: {
  study: Study;
  outcomes: Outcome[];
  evidence: Evidence[];
  signals: Signal[];
  signalsError: StudioError | null;
}) {
  const studyOutcomes = useMemo(
    () => outcomes.filter((outcome) => outcome.study_id && outcome.study_id === study.id),
    [outcomes, study.id],
  );

  return (
    <section className="card study-detail" aria-label={`Study ${study.name}`}>
      <div className="card__head">
        <span className="card__id">
          {study.name} · Wave {study.wave}
        </span>
        <span className="card__meta">{study.status}</span>
      </div>
      <dl className="study-detail__fields">
        <dt>Opened</dt>
        <dd>{formatDate(study.opened_at)}</dd>
        <dt>Closed</dt>
        <dd>{formatDate(study.closed_at)}</dd>
        <dt>Method notes</dt>
        <dd>{study.method_notes ?? "Not recorded"}</dd>
      </dl>
      {studyOutcomes.length === 0 ? (
        <p className="empty-note">No outcomes recorded for this wave yet.</p>
      ) : (
        <ul className="study-detail__outcomes" aria-label="Measured outcomes">
          {studyOutcomes.map((outcome) => (
            <StudyOutcome key={outcome.id ?? outcome.statement} outcome={outcome} evidence={evidence} />
          ))}
        </ul>
      )}
      <StudyTimeline
        study={study}
        outcomes={outcomes}
        evidence={evidence}
        signals={signals}
        error={signalsError}
      />
    </section>
  );
}

export function StudyInspector() {
  const { canvasState, settings } = useStudio();
  const [studies, setStudies] = useState<Study[]>([]);
  const [studiesError, setStudiesError] = useState<StudioError | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [signals, setSignals] = useState<Signal[]>([]);
  const [signalsError, setSignalsError] = useState<StudioError | null>(null);
  const [mode, setMode] = useState<"inspect" | "compare">("inspect");

  useEffect(() => {
    let cancelled = false;
    fetchStudies(settings.mcp_url)
      .then((result) => {
        if (!cancelled) {
          setStudies(result);
          setStudiesError(null);
        }
      })
      .catch((error: unknown) => {
        // A failed read keeps the last list on screen; it never empties it.
        if (!cancelled) {
          setStudiesError(asStudioError(error));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [settings.mcp_url]);

  const outcomes = useMemo(() => canvasState.data?.outcomes ?? [], [canvasState.data]);
  const evidence = useMemo(() => canvasState.data?.evidence ?? [], [canvasState.data]);

  const selected = studies.find((study) => study.id === selectedId) ?? studies[0] ?? null;
  const selectedStudyId = selected?.id ?? null;

  // The selected wave's own subjects: its outcomes, and the evidence linked to
  // one of them. The timeline reads these, never the whole feed.
  const outcomeIds = useMemo(() => {
    if (!selectedStudyId) {
      return [];
    }
    return outcomes
      .filter((outcome) => outcome.study_id === selectedStudyId && outcome.id)
      .map((outcome) => outcome.id as string);
  }, [outcomes, selectedStudyId]);
  const evidenceIds = useMemo(() => {
    const own = new Set(outcomeIds);
    return evidence
      .filter((item) => item.id && item.outcome_id && own.has(item.outcome_id))
      .map((item) => item.id as string);
  }, [evidence, outcomeIds]);

  useEffect(() => {
    let cancelled = false;
    // One subject-scoped read per kind. The feed is capped at its newest page,
    // so a wave whose signals are older than that page would otherwise be
    // reported as having no recorded activity at all. A wave with no outcomes
    // has no subject to read, so the store is not asked to invent one.
    void Promise.all([
      outcomeIds.length
        ? fetchSignals(settings.mcp_url, {
            subjectKind: "outcome",
            subjectIds: outcomeIds,
            limit: SUBJECT_SIGNAL_LIMIT,
          })
        : Promise.resolve<Signal[]>([]),
      evidenceIds.length
        ? fetchSignals(settings.mcp_url, {
            subjectKind: "evidence",
            subjectIds: evidenceIds,
            limit: SUBJECT_SIGNAL_LIMIT,
          })
        : Promise.resolve<Signal[]>([]),
    ])
      .then(([outcomeSignals, evidenceSignals]) => {
        if (cancelled) {
          return;
        }
        // A signal both reads name is still one row in the timeline.
        const byId = new Map<string, Signal>();
        for (const signal of [...outcomeSignals, ...evidenceSignals]) {
          byId.set(signal.id, signal);
        }
        setSignals([...byId.values()]);
        setSignalsError(null);
      })
      .catch((error: unknown) => {
        // A failed signal read is reported on the timeline; it never invents rows.
        if (!cancelled) {
          setSignalsError(asStudioError(error));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [settings.mcp_url, outcomeIds, evidenceIds]);

  return (
    <div className="stack study-inspector" role="region" aria-label="Study inspector">
      {studiesError ? <FailurePanel error={studiesError} /> : null}

      {studies.length === 0 && !studiesError ? (
        <p className="empty-note">No studies opened yet — open a study pass to inspect a wave here.</p>
      ) : null}

      {studies.length > 1 ? (
        <div className="chips" role="group" aria-label="Inspector mode">
          <button
            type="button"
            className={`chip${mode === "inspect" ? " is-on" : ""}`}
            aria-pressed={mode === "inspect"}
            onClick={() => setMode("inspect")}
          >
            Inspect
          </button>
          <button
            type="button"
            className={`chip${mode === "compare" ? " is-on" : ""}`}
            aria-pressed={mode === "compare"}
            onClick={() => setMode("compare")}
          >
            Compare waves
          </button>
        </div>
      ) : null}

      {mode === "compare" && studies.length > 1 ? (
        <StudyComparison studies={studies} outcomes={outcomes} />
      ) : null}

      {mode === "inspect" && studies.length > 1 ? (
        <div className="chips" role="group" aria-label="Studies">
          {studies.map((study) => (
            <button
              key={study.id}
              type="button"
              className={`chip${selected?.id === study.id ? " is-on" : ""}`}
              aria-pressed={selected?.id === study.id}
              onClick={() => setSelectedId(study.id)}
            >
              {study.name} · Wave {study.wave}
            </button>
          ))}
        </div>
      ) : null}

      {mode === "inspect" && selected ? (
        <StudyDetail
          study={selected}
          outcomes={outcomes}
          evidence={evidence}
          signals={signals}
          signalsError={signalsError}
        />
      ) : null}
    </div>
  );
}
