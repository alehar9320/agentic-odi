/**
 * The browser port of `packages/core/src/agentic_odi_core/segmentation.py`
 * (`segment_verdict`, `classify_opportunity`, `OutcomeClusterStrategy`).
 *
 * Pure functions only: the caller supplies the people label, the ids come from
 * the same UUID v5 inputs Python uses, and the timestamp is passed in. The
 * golden fixtures in `packages/core/tests/fixtures/segments.json` are generated
 * by running the Python module, so the two ports cannot drift.
 */

import type { Job, Outcome, Segment, SegmentVerdict, Step } from "../types";
import { isUnderserved, UNDERSERVED_THRESHOLD } from "../lib/odi";
import { NAMESPACE_OID, uuidV5 } from "./uuid";

/** A group of one is a hypothesis, not a segment (`MIN_OUTCOMES_PER_SEGMENT`). */
export const MIN_OUTCOMES_PER_SEGMENT = 2;

const FULL_EVIDENCE_COUNT = 4;

const OBJECT_OF_CONTROL = /\bthe\s+(.+?)(?:\s+(?:when|while|before|after|during|if|as)\b|$)/i;

export type OpportunityClass = "underserved" | "appropriate" | "overserved" | "unscored";

/** Mirrors `classify_opportunity` in core: a missing score is never a segment. */
export function classifyOpportunity(score: number | null | undefined): OpportunityClass {
  if (score === null || score === undefined || !Number.isFinite(score)) {
    return "unscored";
  }
  if (isUnderserved(score)) {
    return "underserved";
  }
  if (score === UNDERSERVED_THRESHOLD) {
    return "appropriate";
  }
  return "overserved";
}

/** Python's `f"{value:g}"`, which the rationale strings are pinned to. */
export function formatNumberG(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "—";
  }
  if (Number.isInteger(value)) {
    return String(value);
  }
  return String(Number(value.toPrecision(6)));
}

function roundHalfEven(value: number): number {
  const floor = Math.floor(value);
  if (Math.abs(value - floor - 0.5) < 1e-9) {
    return floor % 2 === 0 ? floor : floor + 1;
  }
  return Math.round(value);
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return roundHalfEven(value * factor) / factor;
}

function percentWhole(share: number): string {
  return `${roundHalfEven(share * 100)}%`;
}

function isScored(outcome: Outcome): boolean {
  return outcome.importance !== null && outcome.importance !== undefined &&
    outcome.satisfaction !== null && outcome.satisfaction !== undefined;
}

/** Classify a group by its outcomes; `null` means not enough signal. */
export function segmentVerdict(outcomes: Outcome[]): SegmentVerdict | null {
  if (outcomes.length === 0 || !outcomes.every(isScored)) {
    return null;
  }
  if (outcomes.some((outcome) => classifyOpportunity(outcome.opportunity_score) === "underserved")) {
    return "underserved";
  }
  if (
    outcomes.every(
      (outcome) =>
        (outcome.satisfaction as number) >= (outcome.importance as number),
    )
  ) {
    return "overserved";
  }
  return "appropriately_served";
}

export interface ClusterOptions {
  /** The group in the person's own words; omitted means the group is inferred. */
  people?: string | null;
  /** Stamped by the caller so the port stays free of `Date.now()`. */
  createdAt?: string;
}

/** Stable id for a (job, step) cluster, matching `_cluster_id` in core. */
export function segmentId(jobId: string, stepId: string | null): string {
  return uuidV5(NAMESPACE_OID, `segment|${jobId}|${stepId ?? ""}`);
}

/**
 * Mirror of `OutcomeClusterStrategy.segment`: group a job's outcomes by step,
 * keep the groups with enough evidence, and report each as a segment.
 */
export function clusterStrategy(
  jobs: Job[],
  outcomes: Outcome[],
  steps: Step[],
  options: ClusterOptions = {},
): Segment[] {
  const segments: Segment[] = [];
  for (const job of jobs) {
    const jobId = job.id;
    const jobOutcomes = outcomes.filter((outcome) => outcome.job_id === jobId);
    for (const [stepId, group] of byStep(jobOutcomes)) {
      if (group.length < MIN_OUTCOMES_PER_SEGMENT) {
        continue;
      }
      segments.push(buildSegment(job, stepId, group, jobOutcomes, steps, options));
    }
  }
  return segments;
}

function byStep(outcomes: Outcome[]): [string | null, Outcome[]][] {
  const groups = new Map<string | null, Outcome[]>();
  for (const outcome of outcomes) {
    const key = outcome.step_id ?? null;
    const group = groups.get(key);
    if (group) {
      group.push(outcome);
    } else {
      groups.set(key, [outcome]);
    }
  }
  return Array.from(groups.entries());
}

function buildSegment(
  job: Job,
  stepId: string | null,
  group: Outcome[],
  jobOutcomes: Outcome[],
  steps: Step[],
  options: ClusterOptions,
): Segment {
  const step = steps.find((item) => item.id === stepId && item.job_id === job.id);
  const stepLabel = step ? (step.name ?? "") : "the job as a whole";
  const verdict = segmentVerdict(group);
  const [people, inferred] = peopleFor(group, options.people);
  const label = step ? (step.name ?? "") : (job.name ?? "");
  const share = jobOutcomes.length > 0 ? group.length / jobOutcomes.length : 1;
  const size = Math.min(group.length / FULL_EVIDENCE_COUNT, 1);
  return {
    id: segmentId(job.id, stepId),
    job_id: job.id,
    name: `${people}, ${label}`,
    people,
    people_inferred: inferred,
    basis: "job_step_inference",
    job_statement: job.description || job.name || "",
    outcome_ids: group.map((outcome) => outcome.id ?? ""),
    verdict,
    rationale: rationaleFor(verdict, group, stepLabel, inferred, share),
    confidence: roundTo(0.5 * share + 0.5 * size, 2),
    created_at: options.createdAt ?? "",
  };
}

function peopleFor(group: Outcome[], supplied: string | null | undefined): [string, boolean] {
  const named = (supplied ?? "").trim();
  if (named) {
    return [named, false];
  }
  const shared = sharedObject(group);
  if (shared === null) {
    return ["the people this job describes", true];
  }
  return [`the people working on the ${shared}`, true];
}

/** The object of control most of the statements share, if exactly one does. */
function sharedObject(group: Outcome[]): string | null {
  const phrases: string[] = [];
  for (const outcome of group) {
    const match = OBJECT_OF_CONTROL.exec(outcome.statement ?? "");
    if (match) {
      const phrase = match[1].replace(/^[ .,;:]+|[ .,;:]+$/g, "");
      if (phrase) {
        phrases.push(phrase.toLowerCase());
      }
    }
  }
  if (phrases.length === 0) {
    return null;
  }
  const counts = new Map<string, number>();
  for (const phrase of phrases) {
    counts.set(phrase, (counts.get(phrase) ?? 0) + 1);
  }
  const best = Math.max(...counts.values());
  const winners = Array.from(counts.entries())
    .filter(([, count]) => count === best)
    .map(([phrase]) => phrase);
  return winners.length === 1 ? winners[0] : null;
}

const VERDICT_EXPLANATION: Record<SegmentVerdict, string> = {
  underserved: `underserved: at least one outcome scores above ${formatNumberG(UNDERSERVED_THRESHOLD)}`,
  overserved: "overserved: satisfaction is at or above importance everywhere",
  appropriately_served: "appropriately served: scored, and nothing above the line",
};

function rationaleFor(
  verdict: SegmentVerdict | null,
  group: Outcome[],
  stepLabel: string,
  inferred: boolean,
  share: number,
): string {
  const scores = group
    .filter((outcome) => outcome.opportunity_score !== null && outcome.opportunity_score !== undefined)
    .map((outcome) => `${outcome.id}=${formatNumberG(outcome.opportunity_score)}`)
    .join(", ");
  const parts = [
    `${group.length} outcomes on ${stepLabel} (${percentWhole(share)} of the job's outcomes)`,
    verdict ? VERDICT_EXPLANATION[verdict] : "no verdict",
  ];
  parts.push(scores ? `scores: ${scores}` : "no outcome in this group is scored");
  if (inferred) {
    parts.push("the group was inferred from the outcomes, not named by the user");
  }
  return `${parts.join("; ")}.`;
}
