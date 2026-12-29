import { useId, useState } from "react";

import {
  UNDERSERVED_THRESHOLD,
  isUnderserved,
  opportunityScore,
} from "../../lib/odi";

/**
 * Scene two: score it.
 *
 * Two numbers, one score, and the verdict it crosses. The sentence comes before
 * the number so the arithmetic is legible, and the label is read from
 * `isUnderserved` — the same rule core applies. Nothing animates, so a number
 * is never read mid-transition.
 */
export function ScoreScene() {
  const prefix = useId();
  const [importance, setImportance] = useState(9);
  const [satisfaction, setSatisfaction] = useState(3);

  const score = opportunityScore(importance, satisfaction);
  const gap = Math.max(importance - satisfaction, 0);
  const underserved = isUnderserved(score);
  const sentence =
    gap > 0
      ? `Importance ${importance}, plus the ${gap}-point gap, is ${score}.`
      : `Importance ${importance}, with no gap, is ${score}.`;

  return (
    <div className="wizard-score">
      <div className="wizard-slider">
        <label htmlFor={`${prefix}-importance`}>Importance: {importance}</label>
        <input
          id={`${prefix}-importance`}
          type="range"
          min={1}
          max={10}
          step={1}
          value={importance}
          onChange={(event) => setImportance(Number(event.target.value))}
        />
      </div>

      <div className="wizard-slider">
        <label htmlFor={`${prefix}-satisfaction`}>Satisfaction: {satisfaction}</label>
        <input
          id={`${prefix}-satisfaction`}
          type="range"
          min={1}
          max={10}
          step={1}
          value={satisfaction}
          onChange={(event) => setSatisfaction(Number(event.target.value))}
        />
      </div>

      <p className="wizard-score__sentence">{sentence}</p>

      <p
        className={`wizard-score__verdict${underserved ? " is-underserved" : ""}`}
        role="status"
      >
        <span className="wizard-score__value">{score}</span>
        <span className="wizard-score__label">
          {underserved ? "Underserved" : "Served"} — the line is above{" "}
          {UNDERSERVED_THRESHOLD}.
        </span>
      </p>
    </div>
  );
}
