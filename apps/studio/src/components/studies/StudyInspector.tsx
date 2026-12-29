import { useEffect, useMemo, useState } from "react";

import { asStudioError, fetchSignals, fetchStudies, fetchStudyUsage } from "../../api/studioApi";
import { formatOpportunityScore } from "../../lib/odi";
import { useStudio } from "../../state/StudioContext";
import { useCanvasState } from "../../state/canvas/CanvasContext";
import type {
  Evidence,
  Outcome,
  Signal,
  Study,
  StudyUsage,
  StudyUsageReport,
  StudioError,
} from "../../types";
import { FailurePanel } from "../FailurePanel";
import { StudyComparison } from "./StudyComparison";

/** The most signals one subject's history read returns; the route's ceiling. */
export const SUBJECT_SIGNAL_LIMIT = 1000;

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

/** A token count the record carries, or an explicit "Not recorded". */
function formatTokens(value: number | null): string {
  return value === null ? "Not recorded" : value.toLocaleString("en-US");
}

/** A measured duration, or an explicit "Not recorded". */
function formatDuration(value: number | null): string {
  return value === null ? "Not recorded" : `${value} ms`;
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
  loading,
  truncated,
  error,
}: {
  study: Study;
  outcomes: Outcome[];
  evidence: Evidence[];
  signals: Signal[];
  loading: boolean;
  truncated: boolean;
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
      {!error && loading ? <p className="empty-note">Loading signal history…</p> : null}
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
      {!error && !loading && truncated ? (
        <p className="empty-note" role="status">
          Signal history may be incomplete — reached the{" "}
          {SUBJECT_SIGNAL_LIMIT.toLocaleString("en-US")}-signal limit for a subject kind.
        </p>
      ) : null}
      {!error && !loading && !hasSignals ? (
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
  signalsLoading,
  signalsTruncated,
  signalsError,
  usage,
  usageError,
  onAsk,
}: {
  study: Study;
  outcomes: Outcome[];
  evidence: Evidence[];
  signals: Signal[];
  signalsLoading: boolean;
  signalsTruncated: boolean;
  signalsError: StudioError | null;
  usage: StudyUsageReport | null;
  usageError: StudioError | null;
  onAsk: (study: Study) => void;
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
        loading={signalsLoading}
        truncated={signalsTruncated}
        error={signalsError}
      />
      <div className="study-detail__actions">
        <button type="button" className="chip" onClick={() => onAsk(study)}>
          Ask about this study
        </button>
      </div>
      <StudyUsagePanel report={usage} error={usageError} />
    </section>
  );
}

/**
 * A wave's recorded model runs and their totals.
 *
 * A run the provider did not report usage for is absent from the records, and
 * a total is `null` when any run lacks a token half: "Not recorded" is never
 * silently turned into zero.
 */
function StudyUsagePanel({
  report,
  error,
}: {
  report: StudyUsageReport | null;
  error: StudioError | null;
}) {
  return (
    <section className="study-usage" aria-label="Model usage for this study">
      <h3 className="study-usage__title">Model usage</h3>
      {error ? <p className="empty-note">Usage could not be read.</p> : null}
      {!error && !report ? <p className="empty-note">Loading usage…</p> : null}
      {!error && report && report.records.length === 0 ? (
        <p className="empty-note">Not recorded for this wave yet.</p>
      ) : null}
      {!error && report && report.records.length > 0 ? (
        <>
          <dl className="study-usage__totals">
            <div>
              <dt>Runs</dt>
              <dd>{report.totals.runs}</dd>
            </div>
            <div>
              <dt>Input tokens</dt>
              <dd>{formatTokens(report.totals.input_tokens)}</dd>
            </div>
            <div>
              <dt>Output tokens</dt>
              <dd>{formatTokens(report.totals.output_tokens)}</dd>
            </div>
          </dl>
          {!report.totals.complete ? (
            <p className="empty-note">
              Totals are hidden until every run reports both token counts.
            </p>
          ) : null}
          <ul className="study-usage__list">
            {report.records.map((run: StudyUsage) => (
              <li key={run.id} className="study-usage__item">
                <span className="study-usage__model">{run.model}</span>
                <span className="study-usage__provider">{run.provider}</span>
                <span className="study-usage__tokens">
                  {formatTokens(run.input_tokens)} in · {formatTokens(run.output_tokens)} out
                </span>
                <span className="study-usage__duration">{formatDuration(run.duration_ms)}</span>
                <time className="study-usage__time" dateTime={run.created_at}>
                  {formatDate(run.created_at)}
                </time>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

export function StudyInspector() {
  const { settings, ask } = useStudio();
  const { canvasState } = useCanvasState();
  const [studies, setStudies] = useState<Study[]>([]);
  const [studiesError, setStudiesError] = useState<StudioError | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [signals, setSignals] = useState<Signal[]>([]);
  const [signalsFor, setSignalsFor] = useState<string | null>(null);
  const [signalsTruncated, setSignalsTruncated] = useState(false);
  const [signalsError, setSignalsError] = useState<StudioError | null>(null);
  const [usage, setUsage] = useState<StudyUsageReport | null>(null);
  const [usageFor, setUsageFor] = useState<string | null>(null);
  const [usageError, setUsageError] = useState<StudioError | null>(null);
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

  // One selected study for the detail and its usage: an explicit choice wins,
  // otherwise the first opened wave is shown and measured.
  const selected = studies.find((study) => study.id === selectedId) ?? studies[0] ?? null;
  const selectedIdValue = selected?.id ?? null;
  // Nothing is selected (or the list is empty), or the report belongs to
  // another wave: show no usage rather than the previous study's.
  const visibleUsage = usageFor === selectedIdValue ? usage : null;
  const visibleUsageError = usageFor === selectedIdValue ? usageError : null;

  // The selected wave's own subjects: its outcomes, and the evidence linked to
  // one of them. The timeline reads these, never the whole feed.
  const outcomeIds = useMemo(() => {
    if (!selectedIdValue) {
      return [];
    }
    return outcomes
      .filter((outcome) => outcome.study_id === selectedIdValue && outcome.id)
      .map((outcome) => outcome.id as string);
  }, [outcomes, selectedIdValue]);
  const evidenceIds = useMemo(() => {
    const own = new Set(outcomeIds);
    return evidence
      .filter((item) => item.id && item.outcome_id && own.has(item.outcome_id))
      .map((item) => item.id as string);
  }, [evidence, outcomeIds]);

  const hasSubjects = outcomeIds.length > 0 || evidenceIds.length > 0;
  const signalScope = useMemo(
    () =>
      selectedIdValue && hasSubjects
        ? `${settings.mcp_url}\0${selectedIdValue}\0${outcomeIds.join("\0")}\0${evidenceIds.join("\0")}`
        : null,
    [settings.mcp_url, selectedIdValue, hasSubjects, outcomeIds, evidenceIds],
  );
  const signalsLoading = signalScope !== null && signalsFor !== signalScope;
  const signalsCurrent = signalScope !== null && signalsFor === signalScope;
  const visibleSignals = signalsCurrent ? signals : [];
  const visibleSignalsTruncated = signalsCurrent ? signalsTruncated : false;
  const visibleSignalsError = signalsCurrent ? signalsError : null;

  useEffect(() => {
    if (!signalScope) {
      return;
    }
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
        setSignalsTruncated(
          outcomeSignals.length >= SUBJECT_SIGNAL_LIMIT ||
            evidenceSignals.length >= SUBJECT_SIGNAL_LIMIT,
        );
        setSignalsError(null);
        setSignalsFor(signalScope);
      })
      .catch((error: unknown) => {
        // A failed signal read is reported on the timeline; it never invents rows.
        if (!cancelled) {
          setSignals([]);
          setSignalsTruncated(false);
          setSignalsError(asStudioError(error));
          setSignalsFor(signalScope);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [settings.mcp_url, outcomeIds, evidenceIds, signalScope]);

  useEffect(() => {
    if (!selectedIdValue) {
      return;
    }
    let cancelled = false;
    fetchStudyUsage(settings.mcp_url, selectedIdValue)
      .then((report) => {
        if (!cancelled) {
          setUsage(report);
          setUsageFor(selectedIdValue);
          setUsageError(null);
        }
      })
      .catch((error: unknown) => {
        // A failed usage read never erases the records the store does hold;
        // it says the usage half could not be read and keeps the inspector.
        if (!cancelled) {
          setUsage(null);
          setUsageFor(selectedIdValue);
          setUsageError(asStudioError(error));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [settings.mcp_url, selectedIdValue]);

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
          signals={visibleSignals}
          signalsLoading={signalsLoading}
          signalsTruncated={visibleSignalsTruncated}
          signalsError={visibleSignalsError}
          usage={visibleUsage}
          usageError={visibleUsageError}
          onAsk={(study) => ask(`Ask about this study: ${study.name}`, study.id)}
        />
      ) : null}
    </div>
  );
}
