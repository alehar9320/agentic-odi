import { useMemo, useState, type ReactNode } from "react";

import { canvasStatus } from "../../lib/canvasProvenance";
import { useStudio } from "../../state/StudioContext";
import { useCanvasState } from "../../state/canvas/CanvasContext";
import { useNavigationCounts } from "../../state/useNavigationCounts";
import type { WorkspacePanelId } from "../../types";
import {
  ClusterIcon,
  CompassIcon,
  RouteIcon,
  SignalIcon,
  SparkIcon,
  TableIcon,
} from "../icons";
import { findPanel } from "./panels";

interface RailItem {
  id: WorkspacePanelId;
  label: string;
  count: number;
  noun: string;
  icon: ReactNode;
}

/**
 * The artifacts the conversation has produced, sitting above the conversation.
 *
 * This is deliberately not a tab bar: it has no fixed destinations, it derives
 * every chip from real state, and it renders nothing until the thread has made
 * something worth looking at. Clicking a chip is the "regular click" path for
 * people who prefer it; the conversation stays exactly where it was.
 *
 * The counts come from `useNavigationCounts`, the one place that derives them,
 * so a chip cannot promise a number its lens does not show.
 */
export function WorkbenchRail({
  variant = "bar",
  onSelect,
}: {
  variant?: "bar" | "drawer";
  onSelect?: () => void;
} = {}) {
  const { activePanel, openPanel, closePanel, closeStageView } = useStudio();
  const { canvas } = useCanvasState();
  const counts = useNavigationCounts();
  // One tooltip at a time: the chip under the pointer or the keyboard (#696).
  const [openTip, setOpenTip] = useState<WorkspacePanelId | null>(null);

  const items = useMemo<RailItem[]>(() => {
    const rail: RailItem[] = [];
    const add = (
      id: WorkspacePanelId,
      label: string,
      count: number,
      singular: string,
      plural: string,
      icon: ReactNode,
    ) => {
      if (count > 0) {
        rail.push({ id, label, count, noun: count === 1 ? singular : plural, icon });
      }
    };

    add("records", "Records", counts.records, "record", "records", <TableIcon size={14} />);
    add(
      "landscape",
      "Where to focus",
      counts.landscape,
      "opportunity",
      "opportunities",
      <CompassIcon size={14} />,
    );
    add("jobmap", "Steps in the job", counts.jobmap, "step", "steps", <RouteIcon size={14} />);
    add(
      "segments",
      "Who this is for",
      counts.segments,
      "segment",
      "segments",
      <ClusterIcon size={14} />,
    );
    add(
      "evidence",
      "What customers said",
      counts.evidence,
      "signal",
      "signals",
      <SignalIcon size={14} />,
    );
    add("memory", "What I know", counts.memory, "note", "notes", <SparkIcon size={14} />);
    return rail;
  }, [counts]);

  const status = canvasStatus(canvas);

  if (items.length === 0 && !status) {
    return null;
  }

  return (
    <nav className={variant === "drawer" ? "rail rail--drawer" : "rail"} aria-label="Your work">
      {variant === "drawer" && <p className="drawer__heading">Your work</p>}
      <ul className="rail__list">
        {status ? (
          <li>
            <span className="rail__status" title={status.detail}>
              {status.label}
            </span>
          </li>
        ) : null}
        {items.map((item) => {
          const open = activePanel === item.id;
          // The panel registry owns the sentence; a lens without one says what
          // its chip already says rather than opening an empty tooltip.
          const blurb = findPanel(item.id).blurb.trim() || item.label;
          const showing = openTip === item.id;
          return (
            <li key={item.id}>
              <button
                type="button"
                className={`rail__chip${open ? " is-open" : ""}`}
                data-panel={item.id}
                aria-current={open ? "page" : undefined}
                aria-label={`${item.label}, ${item.count} ${item.noun}`}
                aria-describedby={showing ? `rail-tip-${item.id}` : undefined}
                onMouseEnter={() => setOpenTip(item.id)}
                onMouseLeave={() => setOpenTip((current) => (current === item.id ? null : current))}
                onFocus={() => setOpenTip(item.id)}
                onBlur={() => setOpenTip((current) => (current === item.id ? null : current))}
                onClick={(event) => {
                  // The chip is what opened the lens, so it is where focus goes
                  // back to when the lens closes (#810). A browser focuses a
                  // button it was clicked with, but a programmatic activation
                  // does not; without this the lens falls back to whatever had
                  // focus — on an empty stage, the composer it auto-focused —
                  // and closing a lens would drop the caret into the reply box.
                  event.currentTarget.focus();
                  if (open) {
                    (closeStageView ?? closePanel)();
                  } else {
                    openPanel(item.id);
                  }
                  onSelect?.();
                }}
              >
                <span className="rail__icon" aria-hidden="true">
                  {item.icon}
                </span>
                {item.label}{" "}
                <span className="rail__count" key={item.count}>
                  {item.count}
                </span>
                {showing && (
                  <span id={`rail-tip-${item.id}`} className="rail__tip" role="tooltip">
                    {blurb}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
