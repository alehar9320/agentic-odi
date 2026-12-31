import { useCallback, useEffect, useRef } from "react";

import type { CanvasData } from "../types";
import { JOB_STAGES } from "../domain/jobStages";
import { isStarterRecordId } from "../onboarding/sampleCleanup";
import { useNoticesActions } from "../state/notices/NoticesContext";

/**
 * Quiet "first win" acknowledgements.
 *
 * The studio already measures firsts in its funnel (`first_message`,
 * `first_score`, `first_outcome`, `return_session`) but never tells a person
 * when they did something for the first time. This layer turns the first
 * customer words, the first scored outcome, the first complete job map, and
 * the first saved decision brief into one calm line each — shown once per
 * workspace, never again after the record is deleted and recreated by hand.
 *
 * The detection rules are pure so they can be reasoned about and tested
 * without React; the seen set lives in `localStorage["studio.firsts"]`.
 */

export const FIRST_WINS_STORAGE_KEY = "studio.firsts";
export const FIRST_WINS_VERSION = 1;

export type FirstWinId =
  | "first-evidence"
  | "first-score"
  | "first-map"
  | "first-brief";

export interface FirstWin {
  id: FirstWinId;
  line: string;
}

/** One sentence per first win, factual and never congratulatory. */
export const FIRST_WIN_LINES: Record<FirstWinId, string> = {
  "first-evidence": "First customer words captured. Every score starts here.",
  "first-score": "First outcome scored. The loop is started.",
  "first-map": "All eight phases mapped. The job map is complete.",
  "first-brief": "First decision brief saved. That is one the team can read.",
};

/** Canvas-derived wins are announced in this order when several land at once. */
export const FIRST_WIN_PRIORITY: FirstWinId[] = [
  "first-map",
  "first-score",
  "first-evidence",
  "first-brief",
];

export interface FirstWinEvent {
  /** Successful brief downloads/copies this session (incremented by BriefLens). */
  briefSavedCount: number;
  /** The value of `briefSavedCount` on the previous render. */
  previousBriefSavedCount: number;
}

export type FirstWinStorage = Pick<Storage, "getItem" | "setItem">;

function browserStorage(): FirstWinStorage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

interface FirstWinRecord {
  version: number;
  ids: FirstWinId[];
}

function parseSeenFirsts(raw: string): FirstWinId[] | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  if (record.version !== FIRST_WINS_VERSION) {
    return null;
  }
  if (!Array.isArray(record.ids)) {
    return null;
  }
  return record.ids.filter(
    (value): value is FirstWinId =>
      typeof value === "string" &&
      Object.prototype.hasOwnProperty.call(FIRST_WIN_LINES, value),
  );
}

export function readSeenFirsts(
  storage: FirstWinStorage | null = browserStorage(),
): FirstWinId[] {
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(FIRST_WINS_STORAGE_KEY);
    if (!raw) {
      return [];
    }
    const parsed = parseSeenFirsts(raw);
    return parsed ?? [];
  } catch {
    return [];
  }
}

export function writeSeenFirsts(
  ids: readonly FirstWinId[],
  storage: FirstWinStorage | null = browserStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    const record: FirstWinRecord = {
      version: FIRST_WINS_VERSION,
      ids: [...new Set(ids)],
    };
    storage.setItem(FIRST_WINS_STORAGE_KEY, JSON.stringify(record));
  } catch {
    // Storage denied or full: the win is still announced this session, it is
    // simply not remembered past it.
  }
}

/**
 * Detect the single first win, if any, that became true between the previous
 * canvas and the next one.
 *
 * Pure: given the same inputs it always returns the same win, so it can be
 * tested without React. A win is only reported on the transition into its
 * state, never while it holds steady, and never for sample/starter rows.
 *
 * Priority when several wins land in the same tick: map > score > evidence
 * > brief.
 */
export function detectFirstWin(
  previous: CanvasData | null,
  next: CanvasData | null,
  event: FirstWinEvent,
): FirstWin | null {
  const won: FirstWinId[] = [];

  if (jobMapComplete(next) && !jobMapComplete(previous)) {
    won.push("first-map");
  }
  if (hasScoredOutcome(next) && !hasScoredOutcome(previous)) {
    won.push("first-score");
  }
  if (hasRealEvidence(next) && !hasRealEvidence(previous)) {
    won.push("first-evidence");
  }
  if (event.briefSavedCount > 0 && event.previousBriefSavedCount === 0) {
    won.push("first-brief");
  }

  if (won.length === 0) {
    return null;
  }

  for (const id of FIRST_WIN_PRIORITY) {
    if (won.includes(id)) {
      return { id, line: FIRST_WIN_LINES[id] };
    }
  }
  return null;
}

/** True when any job's non-starter steps cover all eight Universal Job Map phases. */
function jobMapComplete(canvas: CanvasData | null): boolean {
  if (!canvas) {
    return false;
  }
  const phases = new Set(JOB_STAGES.map((stage) => stage.id));
  for (const job of canvas.jobs) {
    const covered = new Set<string>();
    for (const step of canvas.steps) {
      if (
        step.job_id === job.id &&
        step.stage &&
        !(step.id ? isStarterRecordId(step.id) : false)
      ) {
        covered.add(step.stage);
      }
    }
    if (phases.size === covered.size && [...phases].every((phase) => covered.has(phase))) {
      return true;
    }
  }
  return false;
}

/** True when any outcome carries a stored opportunity score (not a starter row). */
function hasScoredOutcome(canvas: CanvasData | null): boolean {
  return (
    canvas?.outcomes.some(
      (outcome) =>
        outcome.opportunity_score != null &&
        !(outcome.id ? isStarterRecordId(outcome.id) : false),
    ) ?? false
  );
}

/** True when any non-sample evidence record carries non-sample content. */
function hasRealEvidence(canvas: CanvasData | null): boolean {
  return (
    canvas?.evidence?.some(
      (record) => !isStarterRecordId(record.id) && Boolean(record.content?.trim()),
    ) ?? false
  );
}

/**
 * Hook: announce at most one first win as the canvas and the brief-saved
 * counter change, each exactly once per workspace.
 *
 * Renders through the existing toast/status surface via `pushToast`; never
 * moves focus and never throws when storage is unavailable.
 */
export function useFirstWinNote(
  canvas: CanvasData | null,
  briefSavedCount: number,
): void {
  const { pushToast } = useNoticesActions();
  const previousCanvas = useRef<CanvasData | null>(null);
  const previousBriefCount = useRef(0);
  const baselined = useRef(false);
  const seen = useRef<Set<FirstWinId> | null>(null);

  if (seen.current === null) {
    seen.current = new Set(readSeenFirsts());
  }

  const announce = useCallback(
    (win: FirstWin) => {
      const known = seen.current!;
      if (known.has(win.id)) {
        return;
      }
      known.add(win.id);
      pushToast("info", win.line);
      writeSeenFirsts([...known]);
    },
    [pushToast],
  );

  useEffect(() => {
    if (canvas === null) {
      return;
    }
    // The canvas already on screen when the shell mounts is not a win: the
    // person did that work before this session, so acknowledging it would be
    // retroactive. Only changes that land while they are here are announced.
    if (!baselined.current) {
      baselined.current = true;
      previousCanvas.current = canvas;
      previousBriefCount.current = briefSavedCount;
      return;
    }
    const win = detectFirstWin(previousCanvas.current, canvas, {
      briefSavedCount,
      previousBriefSavedCount: previousBriefCount.current,
    });
    if (win) {
      announce(win);
    }
    previousCanvas.current = canvas;
    previousBriefCount.current = briefSavedCount;
  }, [canvas, briefSavedCount, announce]);
}
