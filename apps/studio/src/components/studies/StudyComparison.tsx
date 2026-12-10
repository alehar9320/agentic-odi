import { useMemo, useState } from "react";

import { formatOpportunityScore } from "../../lib/odi";
import type { Outcome, Study } from "../../types";
import { buildWaveComparison, type WaveComparison, type WaveOutcome } from "./studyComparison";

/**
 * A read-only comparison of two study waves (#1150).
 *
 * Two waves of the same study (same `job_id` and `name`) are placed side by
 * side. An outcome pairs across the waves only when its `statement` text is
 * exactly equal and appears exactly once in each wave; a statement that appears
 * more than once in either wave is shown as unmatched rather than guessed into
 * a pair. Every score shown is the value the record already holds — a missing
 * score renders as unavailable, never as a zero — and nothing here recomputes a
 * score, ranks an improvement, or picks a baseline. The pairing itself lives in
 * the pure `buildWaveComparison` (#1150).
 */

/** The three stored scores for one outcome, side by side. */
function MetricGroup({ row, label }: { row: WaveOutcome; label: string }) {
  return (
    <div className="metrics" aria-label={label}>
      <div className="metric">
        <span className="metric__label">Importance</span>
        <span className="metric__value">{formatOpportunityScore(row.importance)}</span>
      </div>
      <div className="metric">
        <span className="metric__label">Satisfaction</span>
        <span className="metric__value">{formatOpportunityScore(row.satisfaction)}</span>
      </div>
      <div className="metric">
        <span className="metric__label">Opportunity</span>
        <span className="metric__value">{formatOpportunityScore(row.opportunity)}</span>
      </div>
    </div>
  );
}

function ComparisonResults({
  comparison,
  leftName,
  rightName,
}: {
  comparison: WaveComparison;
  leftName: string;
  rightName: string;
}) {
  const hasRows =
    comparison.matched.length > 0 ||
    comparison.leftOnly.length > 0 ||
    comparison.rightOnly.length > 0 ||
    comparison.duplicates.length > 0;

  if (!hasRows) {
    return <p className="empty-note">Neither wave has recorded outcomes to compare.</p>;
  }

  return (
    <div className="stack study-comparison__results">
      {comparison.matched.length > 0 ? (
        <section aria-label="Matched outcomes">
          <h3 className="study-comparison__title">Matched outcomes</h3>
          <ul className="study-comparison__matched">
            {comparison.matched.map((row) => (
              <li key={row.statement} className="study-comparison__match">
                <p className="study-comparison__statement">{row.statement}</p>
                <div className="study-comparison__sides">
                  <MetricGroup row={row.left} label={`${leftName} scores`} />
                  <MetricGroup row={row.right} label={`${rightName} scores`} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {comparison.leftOnly.length > 0 ? (
        <section aria-label={`Only in ${leftName}`}>
          <h3 className="study-comparison__title">Only in {leftName}</h3>
          <ul className="study-comparison__matched">
            {comparison.leftOnly.map((row, index) => (
              <li key={`${row.statement}:${index}`} className="study-comparison__match">
                <p className="study-comparison__statement">{row.statement || "Untitled outcome"}</p>
                <MetricGroup row={row} label={`${leftName} scores`} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {comparison.rightOnly.length > 0 ? (
        <section aria-label={`Only in ${rightName}`}>
          <h3 className="study-comparison__title">Only in {rightName}</h3>
          <ul className="study-comparison__matched">
            {comparison.rightOnly.map((row, index) => (
              <li key={`${row.statement}:${index}`} className="study-comparison__match">
                <p className="study-comparison__statement">{row.statement || "Untitled outcome"}</p>
                <MetricGroup row={row} label={`${rightName} scores`} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {comparison.duplicates.length > 0 ? (
        <section aria-label="Duplicate statements">
          <h3 className="study-comparison__title">Duplicate statements (not paired)</h3>
          <ul className="study-comparison__matched">
            {comparison.duplicates.map((row) => (
              <li key={row.statement} className="study-comparison__match">
                <p className="study-comparison__statement">{row.statement}</p>
                {row.left.length > 0 ? (
                  <div className="study-comparison__sides">
                    {row.left.map((item, index) => (
                      <MetricGroup key={`l:${index}`} row={item} label={`${leftName} scores`} />
                    ))}
                  </div>
                ) : null}
                {row.right.length > 0 ? (
                  <div className="study-comparison__sides">
                    {row.right.map((item, index) => (
                      <MetricGroup key={`r:${index}`} row={item} label={`${rightName} scores`} />
                    ))}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

/** A `<select>` of the available waves. */
function WavePicker({
  label,
  studies,
  value,
  onChange,
}: {
  label: string;
  studies: Study[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <label className="study-comparison__picker">
      <span className="study-comparison__picker-label">{label}</span>
      <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Select a wave…</option>
        {studies.map((study) => (
          <option key={study.id} value={study.id}>
            {study.name} · Wave {study.wave}
          </option>
        ))}
      </select>
    </label>
  );
}

export function StudyComparison({ studies, outcomes }: { studies: Study[]; outcomes: Outcome[] }) {
  const [leftId, setLeftId] = useState("");
  const [rightId, setRightId] = useState("");

  const left = studies.find((study) => study.id === leftId) ?? null;
  const right = studies.find((study) => study.id === rightId) ?? null;

  const sameStudy =
    left != null && right != null && left.job_id === right.job_id && left.name === right.name;
  const comparable = sameStudy && left?.id !== right?.id;

  const comparison = useMemo(() => {
    if (!comparable || !left || !right) {
      return null;
    }
    const leftOutcomes = outcomes.filter((outcome) => outcome.study_id && outcome.study_id === left.id);
    const rightOutcomes = outcomes.filter((outcome) => outcome.study_id && outcome.study_id === right.id);
    return buildWaveComparison(leftOutcomes, rightOutcomes);
  }, [comparable, left, right, outcomes]);

  const bothSelected = left != null && right != null;

  return (
    <section className="card study-comparison" aria-label="Study wave comparison">
      <div className="card__head">
        <span className="card__id">Compare two waves</span>
      </div>

      <div className="study-comparison__pickers">
        <WavePicker label="First wave" studies={studies} value={leftId} onChange={setLeftId} />
        <WavePicker label="Second wave" studies={studies} value={rightId} onChange={setRightId} />
      </div>

      {!bothSelected ? (
        <p className="empty-note">Select two waves from the same study to compare them.</p>
      ) : null}

      {bothSelected && !comparable ? (
        <p className="empty-note">
          {left?.id === right?.id
            ? "Choose two different waves to compare."
            : "These waves are from different studies and cannot be compared."}
        </p>
      ) : null}

      {comparison && left && right ? (
        <ComparisonResults
          comparison={comparison}
          leftName={`Wave ${left.wave}`}
          rightName={`Wave ${right.wave}`}
        />
      ) : null}
    </section>
  );
}