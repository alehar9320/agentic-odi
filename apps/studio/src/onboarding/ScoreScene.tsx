import { useId, useState } from "react";

import { UNDERSERVED_THRESHOLD, isUnderserved, opportunityScore } from "../lib/odi";
import { SAMPLE_OUTCOMES, SAMPLE_OUTCOME_ID } from "../lib/sampleLoop";

/**
 * Scene two: score it.
 *
 * Two sliders produce the score with the same formula the store uses, and the
 * sentence that explains the number is shown before the number itself. Moving
 * satisfaction from 3 to 9 drops the score under the threshold and flips the
 * label, so the person sees what the score is for rather than a value.
 */

const SAMPLE = SAMPLE_OUTCOMES.find((outcome) => outcome.id === SAMPLE_OUTCOME_ID);

const MIN = 1;
const MAX = 10;

function Label({ underserved }: { underserved: boolean }) {
  return (
    <span
      className={
        underserved ? "wizard-score__label is-underserved" : "wizard-score__label"
      }
    >
      {underserved ? "Underserved — worth building for" : "Served well enough — not yet worth building"}
    </span>
  );
}

interface ScoreSceneProps {
  importance?: number;
  satisfaction?: number;
  onChange?: (ratings: { importance: number; satisfaction: number }) => void;
}

export function ScoreScene({
  importance: controlledImportance,
  satisfaction: controlledSatisfaction,
  onChange,
}: ScoreSceneProps = {}) {
  const [localImportance, setLocalImportance] = useState(SAMPLE?.importance ?? 9);
  const [localSatisfaction, setLocalSatisfaction] = useState(SAMPLE?.satisfaction ?? 3);
  const importance = controlledImportance ?? localImportance;
  const satisfaction = controlledSatisfaction ?? localSatisfaction;
  const prefix = useId();

  const setImportance = (next: number) => {
    setLocalImportance(next);
    onChange?.({ importance: next, satisfaction });
  };
  const setSatisfaction = (next: number) => {
    setLocalSatisfaction(next);
    onChange?.({ importance, satisfaction: next });
  };

  const score = opportunityScore(importance, satisfaction);
  const gap = Math.max(importance - satisfaction, 0);
  const underserved = isUnderserved(score);

  return (
    <div className="wizard-score">
      <p className="wizard-score__outcome">
        <span className="badge badge--amber">Sample</span> {SAMPLE?.statement}
      </p>

      <div className="wizard-score__sliders">
        <div className="field wizard-score__field">
          <label htmlFor={`${prefix}-importance`}>
            Importance <span className="wizard-score__value">{importance}</span>
          </label>
          <input
            id={`${prefix}-importance`}
            className="input"
            type="range"
            min={MIN}
            max={MAX}
            step={1}
            value={importance}
            onChange={(event) => setImportance(Number(event.target.value))}
          />
          <span className="wizard-score__scale" aria-hidden="true">
            <span>Not important</span>
            <span>Essential</span>
          </span>
        </div>

        <div className="field wizard-score__field">
          <label htmlFor={`${prefix}-satisfaction`}>
            Satisfaction today <span className="wizard-score__value">{satisfaction}</span>
          </label>
          <input
            id={`${prefix}-satisfaction`}
            className="input"
            type="range"
            min={MIN}
            max={MAX}
            step={1}
            value={satisfaction}
            onChange={(event) => setSatisfaction(Number(event.target.value))}
          />
          <span className="wizard-score__scale" aria-hidden="true">
            <span>Badly served</span>
            <span>Solved</span>
          </span>
        </div>
      </div>

      <div role="status" aria-live="polite">
        <p className="wizard-score__sentence">
          Importance {importance}, plus the {gap}-point gap, is{" "}
          <strong className="wizard-score__number">{score}</strong>.
        </p>

        <p className="wizard-score__verdict">
          <Label underserved={underserved} />
          <span className="wizard-score__threshold">
            Above {UNDERSERVED_THRESHOLD} is underserved.
          </span>
        </p>
      </div>
    </div>
  );
}
