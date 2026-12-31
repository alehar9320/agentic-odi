import { useEffect, useRef, useState, type ReactElement } from "react";

import type { CanvasData, StudioBrief } from "../../types";
import { proofTrail, type ProofTrail } from "../../lib/proofTrail";
import { useStudio } from "../../state/StudioContext";

/** Key under which the collapsed preference is remembered for this browser. */
const COLLAPSED_KEY = "studio.proofTrail.collapsed";

function readCollapsed(defaultValue: boolean): boolean {
  if (typeof window === "undefined") {
    return defaultValue;
  }
  try {
    const raw = window.localStorage.getItem(COLLAPSED_KEY);
    if (raw === null) {
      return defaultValue;
    }
    return raw === "true";
  } catch {
    return defaultValue;
  }
}

function writeCollapsed(value: boolean): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(COLLAPSED_KEY, String(value));
  } catch {
    // Storage denied or full: the preference lasts this session only.
  }
}

function marker(done: boolean, justCompleted: boolean): React.ReactNode {
  return (
    <span
      className="proof-beat__marker"
      data-just-completed={justCompleted ? "true" : undefined}
      aria-hidden="true"
    >
      {done ? "\u25CF" : "\u25CB"}
    </span>
  );
}

export function ProofTrail({
  canvas,
  brief,
}: {
  canvas: CanvasData | null;
  brief: StudioBrief | null;
}): ReactElement | null {
  const { openPanel } = useStudio();
  const [collapsed, setCollapsed] = useState(() => readCollapsed(false));
  const [justCompleted, setJustCompleted] = useState<string | null>(null);
  const prevDoneOrder = useRef<string[] | null>(null);

  const trail: ProofTrail | null = proofTrail({ canvas, brief });

  const doneIds = trail
    ? trail.beats.filter((beat) => beat.done).map((beat) => beat.id).sort()
    : [];
  const doneKey = doneIds.join(",");
  const noTrail = trail === null;

  useEffect(() => {
    if (noTrail) {
      // No job yet: reset so the next job seeds instead of animating.
      prevDoneOrder.current = null;
      return;
    }
    const prev = prevDoneOrder.current;
    if (prev === null) {
      // Seed on mount (or after a reset) so a complete board never pops on
      // load; only a flip from incomplete to complete animates.
      prevDoneOrder.current = doneIds;
      return;
    }
    const newlyCompleted = doneIds.filter((id) => !prev.includes(id));
    prevDoneOrder.current = doneIds;
    if (newlyCompleted.length > 0) {
      setJustCompleted(newlyCompleted[0]);
      const timer = setTimeout(() => setJustCompleted(null), 700);
      return () => clearTimeout(timer);
    }
  // `doneKey` is the stable, content-derived key; `doneIds` is derived from
  // the same beats and is deliberately not a dependency, or the effect would
  // re-run every render and cancel the one-shot pop timer it just set.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [doneKey, noTrail]);

  if (!trail) {
    return null;
  }

  const handleToggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    writeCollapsed(next);
  };

  const handleNextMove = () => {
    if (!trail.nextMove) {
      return;
    }
    openPanel(trail.nextMove.panel);
  };

  return (
    <section className="proof-trail fade-in" aria-label="Proof trail">
      <div className="proof-trail__header" role="group" aria-label={trail.jobName}>
        <span className="proof-trail__eyebrow">Proof trail</span>
        <span className="proof-trail__chip">{trail.sample ? "Sample" : null}</span>
        <span className="proof-trail__count">{trail.countLine}</span>
        <button
          type="button"
          className="proof-trail__toggle"
          aria-pressed={!collapsed}
          aria-label={collapsed ? "Expand proof trail" : "Collapse proof trail"}
          onClick={handleToggle}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              handleToggle();
            }
          }}
        >
          {collapsed ? "\u25B8" : "\u25BE"}
        </button>
      </div>
      {!collapsed && (
        <>
          <div className="proof-trail__beats">
            {trail.beats.map((beat) => (
              <div key={beat.id} className="proof-beat">
                {marker(beat.done, justCompleted === beat.id)}
                <span className="proof-beat__label">{beat.label}</span>
              </div>
            ))}
          </div>
          {trail.nextMove && (
            <button type="button" className="proof-trail__next" onClick={handleNextMove}>
              {trail.nextMove.label}
            </button>
          )}
        </>
      )}
    </section>
  );
}
