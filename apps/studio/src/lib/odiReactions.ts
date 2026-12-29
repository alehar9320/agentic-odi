import { JOB_STAGES } from "../domain/jobStages";
import { isSimulatedCanvas } from "./canvasProvenance";
import { hasScore, isUnderserved } from "./odi";
import type { CanvasData, Step } from "../types";

export type OdiReactionKind = "spark" | "hop" | "settle";

export interface OdiReaction {
  /** Monotonic id: a new reaction of the same kind still replays the animation. */
  id: number;
  kind: OdiReactionKind;
}

type Listener = (reaction: OdiReaction | null) => void;

let current: OdiReaction | null = null;
let sequence = 0;
const listeners = new Set<Listener>();

/** The latest reaction, if one is showing. The home button renders it for one pass. */
export function getOdiReaction(): OdiReaction | null {
  return current;
}

/**
 * Subscribe to reactions. The listener is not called with the current reaction:
 * a mounting home control starts empty, so a reaction that finished before it
 * appeared never replays.
 */
export function subscribeOdiReaction(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Publish one reaction. Only the newest is held: a new trigger restarts it. */
export function emitOdiReaction(kind: OdiReactionKind): void {
  current = { id: ++sequence, kind };
  for (const listener of listeners) listener(current);
}

export interface OdiCanvasSnapshot {
  /** Ids of the workspace's scored, non-sample outcomes, in canvas order. */
  scoredOutcomeIds: string[];
  /** Job ids whose steps cover every phase. */
  completeJobIds: string[];
}

/**
 * The parts of the canvas the mascot reacts to. A demo canvas is the product's
 * own sample, so it never counts as someone's first score or finished map.
 */
export function canvasSnapshot(canvas: CanvasData | null | undefined): OdiCanvasSnapshot {
  if (!canvas || isSimulatedCanvas(canvas)) {
    return { scoredOutcomeIds: [], completeJobIds: [] };
  }
  const scoredOutcomeIds = canvas.outcomes
    .filter((outcome) => hasScore(outcome.opportunity_score))
    .map((outcome) => outcome.id ?? "")
    .filter(Boolean);
  const stepsByJob = new Map<string, Step[]>();
  for (const step of canvas.steps) {
    if (!step.job_id) continue;
    const jobSteps = stepsByJob.get(step.job_id) ?? [];
    jobSteps.push(step);
    stepsByJob.set(step.job_id, jobSteps);
  }
  const completeJobIds = [...stepsByJob.entries()]
    .filter(([, jobSteps]) => jobSteps.length >= JOB_STAGES.length)
    .map(([jobId]) => jobId);
  return { scoredOutcomeIds, completeJobIds };
}

/**
 * The reaction a canvas transition earns. The first real score sparks; the first
 * completed job map settles. A finished map outranks a first score only when both
 * land in one write, because one reaction can play at a time.
 */
export function reactionForCanvasTransition(
  previous: OdiCanvasSnapshot,
  next: OdiCanvasSnapshot,
): OdiReactionKind | null {
  const firstScore =
    previous.scoredOutcomeIds.length === 0 && next.scoredOutcomeIds.length > 0;
  const firstCompleteMap =
    previous.completeJobIds.length === 0 && next.completeJobIds.length > 0;
  if (firstCompleteMap) return "settle";
  if (firstScore) return "spark";
  return null;
}

/**
 * The reaction a score save earns: a hop only when the score crosses above 10,
 * using the same strict comparison as the formula's underserved rule. A first
 * score is left to the canvas transition so the workspace's first score sparks
 * once rather than every save on an already-scored board.
 */
export function reactionForScoreSave(
  previousScore: number | null | undefined,
  nextScore: number | null | undefined,
): OdiReactionKind | null {
  if (nextScore === null || nextScore === undefined) return null;
  if (isUnderserved(nextScore) && !isUnderserved(previousScore)) return "hop";
  return null;
}
