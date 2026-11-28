import { useEffect, useMemo, useState } from "react";

import { asStudioError, fetchStudies } from "../../api/studioApi";
import { formatOpportunityScore } from "../../lib/odi";
import { useStudio } from "../../state/StudioContext";
import type { Evidence, Outcome, StudioError, Study } from "../../types";
import { FailurePanel } from "../FailurePanel";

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

function StudyDetail({ study, outcomes, evidence }: { study: Study; outcomes: Outcome[]; evidence: Evidence[] }) {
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
    </section>
  );
}

export function StudyInspector() {
  const { canvasState, settings } = useStudio();
  const [studies, setStudies] = useState<Study[]>([]);
  const [studiesError, setStudiesError] = useState<StudioError | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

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

  return (
    <div className="stack study-inspector" role="region" aria-label="Study inspector">
      {studiesError ? <FailurePanel error={studiesError} /> : null}

      {studies.length === 0 && !studiesError ? (
        <p className="empty-note">No studies opened yet — open a study pass to inspect a wave here.</p>
      ) : null}

      {studies.length > 1 ? (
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

      {selected ? <StudyDetail study={selected} outcomes={outcomes} evidence={evidence} /> : null}
    </div>
  );
}
