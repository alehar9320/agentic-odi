import type { ReactNode } from "react";

import { BoltIcon, CompassIcon, SignalIcon, SparkIcon } from "../components/icons";
import { GOALS, type GoalIconName, type GoalId } from "./content";

/* ------------------------------------------------------------------ */
/* Shared                                                             */
/* ------------------------------------------------------------------ */

const ICONS: Record<GoalIconName, ReactNode> = {
  spark: <SparkIcon size={18} />,
  bolt: <BoltIcon size={18} />,
  compass: <CompassIcon size={18} />,
  signal: <SignalIcon size={18} />,
};

function GoalIcon({ name }: { name: GoalIconName }) {
  return (
    <span className="wizard-goal__icon" aria-hidden="true">
      {ICONS[name]}
    </span>
  );
}

/* ------------------------------------------------------------------ */
/* The starting point                                                 */
/* ------------------------------------------------------------------ */

export function GoalStep({
  goal,
  onSelect,
}: {
  goal: GoalId | null;
  onSelect: (goal: GoalId) => void;
}) {
  return (
    <>
      <div className="wizard-goals" role="group" aria-label="Choose a starting point">
        {GOALS.map((option) => {
          const selected = option.id === goal;
          return (
            <button
              key={option.id}
              type="button"
              className="wizard-goal"
              aria-pressed={selected}
              onClick={() => onSelect(option.id)}
            >
              <GoalIcon name={option.icon} />
              <span className="wizard-goal__copy">
                <span className="wizard-goal__title">
                  {option.title}
                  {selected ? (
                    <span className="wizard-goal__check" aria-hidden="true">
                      ✓
                    </span>
                  ) : null}
                </span>
                <span className="wizard-goal__blurb">{option.blurb}</span>
              </span>
            </button>
          );
        })}
      </div>
      <p className="wizard-hint">
        {goal
          ? "Continue when you are ready. Everything stays one message away."
          : "Pick one to start."}
      </p>
    </>
  );
}
