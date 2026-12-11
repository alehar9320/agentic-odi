import { useMemo } from "react";

import { buildRecords } from "../lib/records";
import type { WorkspacePanelId } from "../types";
import { useStudio } from "./StudioContext";

/**
 * The destinations the map prints a number for. Brief, Catch up, Capture,
 * Settings and the dashboard have no single list of rows, so they are not here:
 * every number on the map is the number of rows its lens renders.
 */
export type CountedPanelId = Extract<
  WorkspacePanelId,
  "records" | "landscape" | "jobmap" | "segments" | "evidence" | "memory"
>;

export type NavigationCounts = Record<CountedPanelId, number>;

/**
 * How many records each destination holds.
 *
 * Every number here is the array the destination's own panel maps over, so a
 * count that disagrees with the list below it is a bug in one place and the fix
 * is in this file. `WorkbenchRail.parity.test.tsx` renders the real panels and
 * asserts the equality, so the promise cannot be decoration.
 */
export function useNavigationCounts(): NavigationCounts {
  const { canvas, memory, segments } = useStudio();

  return useMemo<NavigationCounts>(() => {
    const jobs = canvas?.jobs ?? [];
    const steps = canvas?.steps ?? [];
    // The job map opens on the first job and shows only its steps, so a count
    // of every step in the store would promise rows the panel never renders.
    const firstJobId = jobs[0]?.id;
    const mappedSteps = firstJobId
      ? steps.filter((step) => !step.job_id || step.job_id === firstJobId)
      : steps;

    return {
      records: buildRecords(canvas).length,
      landscape: (canvas?.outcomes ?? []).length,
      jobmap: mappedSteps.length,
      segments: segments.length,
      // The evidence lens lists the stored evidence records, not the outcomes
      // that happen to carry a note: those were two different numbers.
      evidence: (canvas?.evidence ?? []).length,
      // A dismissed note is not in the panel, so it is not in the count.
      memory: memory.filter((note) => note.status !== "dismissed").length,
    };
  }, [canvas, memory, segments]);
}
