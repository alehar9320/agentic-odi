/**
 * TS port of `agentic_odi_core.segmentation` (stage 5), pure and I/O-free.
 *
 * Source: `packages/core/src/agentic_odi_core/segmentation.py`
 * (`segment_verdict` and `OutcomeClusterStrategy.segment`). The behaviour is
 * pinned by `packages/core/tests/fixtures/segments.json`, generated from Python
 * by `scripts/export_domain_fixtures.py segments`; `segmentation.test.ts`
 * replays it. Nothing here reads the clock or a random source.
 */

import { uuid5 } from "./uuid5";

export type SegmentVerdict = "underserved" | "overserved" | "appropriately_served";
export type SegmentBasis = "job_step_inference" | "research_evidence";
export type OpportunitySegment = "underserved" | "appropriate" | "overserved" | "unscored";

/** Opportunity scores above this line are underserved (`UNDERSERVED_SCORE`). */
export const UNDERSERVED_SCORE = 10;

/** A group of one is a hypothesis, not a segment. */
export const MIN_OUTCOMES_PER_SEGMENT = 2;

const FULL_EVIDENCE_COUNT = 4;

const OBJECT_OF_CONTROL =
  /\bthe\s+(.+?)(?:\s+(?:when|while|before|after|during|if|as)\b|$)/i;

export interface OutcomeLike {
  id: string;
  job_id: string;
  step_id?: string | null;
  statement: string;
  importance?: number | null;
  satisfaction?: number | null;
  opportunity_score?: number | null;
}

export interface JobLike {
  id: string;
  name: string;
  description?: string | null;
}

export interface StepLike {
  id: string;
  job_id: string;
  name: string;
  order: number;
}

export interface Segment {
  id: string;
  job_id: string | null;
  name: string;
  people: string;
  people_inferred: boolean;
  basis: SegmentBasis;
  job_statement: string;
  outcome_ids: string[];
  verdict: SegmentVerdict | null;
  rationale: string;
  confidence: number;
}

export interface ClusterOptions {
  steps?: StepLike[];
  people?: string | null;
  evidencedOutcomeIds?: Iterable<string>;
}

export function classifyOpportunity(score: number | null | undefined): OpportunitySegment {
  if (score === null || score === undefined || !Number.isFinite(score)) {
    return "unscored";
  }
  if (score > UNDERSERVED_SCORE) return "underserved";
  if (score === UNDERSERVED_SCORE) return "appropriate";
  return "overserved";
}

function scored(outcome: OutcomeLike): boolean {
  return outcome.importance !== null && outcome.importance !== undefined
    && outcome.satisfaction !== null && outcome.satisfaction !== undefined;
}

export function segmentVerdict(outcomes: OutcomeLike[]): SegmentVerdict | null {
  if (outcomes.length === 0 || !outcomes.every(scored)) {
    return null;
  }
  if (outcomes.some((outcome) => classifyOpportunity(outcome.opportunity_score) === "underserved")) {
    return "underserved";
  }
  if (
    outcomes.every(
      (outcome) => (outcome.satisfaction as number) >= (outcome.importance as number),
    )
  ) {
    return "overserved";
  }
  return "appropriately_served";
}

export function clusterStrategy(
  jobs: JobLike[],
  outcomes: OutcomeLike[],
  options: ClusterOptions = {},
): Segment[] {
  const steps = options.steps ?? [];
  const evidenced = new Set(options.evidencedOutcomeIds ?? []);
  const segments: Segment[] = [];

  for (const job of jobs) {
    const jobOutcomes = outcomes.filter((outcome) => outcome.job_id === job.id);
    for (const [stepId, group] of byStep(jobOutcomes)) {
      if (group.length < MIN_OUTCOMES_PER_SEGMENT) continue;
      segments.push(buildSegment(job, stepId, group, jobOutcomes, steps, options.people, evidenced));
    }
  }
  return segments;
}

function byStep(outcomes: OutcomeLike[]): [string | null, OutcomeLike[]][] {
  const groups = new Map<string | null, OutcomeLike[]>();
  for (const outcome of outcomes) {
    const key = outcome.step_id ?? null;
    const existing = groups.get(key);
    if (existing) {
      existing.push(outcome);
    } else {
      groups.set(key, [outcome]);
    }
  }
  return [...groups.entries()];
}

function buildSegment(
  job: JobLike,
  stepId: string | null,
  group: OutcomeLike[],
  jobOutcomes: OutcomeLike[],
  steps: StepLike[],
  suppliedPeople: string | null | undefined,
  evidenced: Set<string>,
): Segment {
  const step = steps.find((item) => item.id === stepId && item.job_id === job.id) ?? null;
  const stepLabel = step !== null ? step.name : "the job as a whole";
  const verdict = segmentVerdict(group);
  const [people, inferred] = inferPeople(group, suppliedPeople);
  const label = step !== null ? step.name : job.name;
  const share = jobOutcomes.length > 0 ? group.length / jobOutcomes.length : 1;
  const size = Math.min(group.length / FULL_EVIDENCE_COUNT, 1);
  const basis: SegmentBasis =
    !inferred && group.every((outcome) => evidenced.has(outcome.id))
      ? "research_evidence"
      : "job_step_inference";
  return {
    id: uuid5(`segment|${job.id}|${stepId ?? ""}`),
    job_id: job.id,
    name: `${people}, ${label}`,
    people,
    people_inferred: inferred,
    basis,
    job_statement: job.description || job.name,
    outcome_ids: group.map((outcome) => outcome.id),
    verdict,
    rationale: rationale(verdict, group, stepLabel, inferred, share),
    confidence: roundHalfEven(0.5 * share + 0.5 * size, 2),
  };
}

function inferPeople(
  group: OutcomeLike[],
  suppliedPeople: string | null | undefined,
): [string, boolean] {
  const supplied = (suppliedPeople ?? "").trim();
  if (supplied) return [supplied, false];
  const shared = sharedObject(group);
  if (shared === null) return ["the people this job describes", true];
  return [`the people working on the ${shared}`, true];
}

const VERDICT_EXPLANATION: Record<SegmentVerdict, string> = {
  underserved: `underserved: at least one outcome scores above ${formatG(UNDERSERVED_SCORE)}`,
  overserved: "overserved: satisfaction is at or above importance everywhere",
  appropriately_served: "appropriately served: scored, and nothing above the line",
};

function rationale(
  verdict: SegmentVerdict | null,
  group: OutcomeLike[],
  stepLabel: string,
  inferred: boolean,
  share: number,
): string {
  const scores = group
    .filter((outcome) => outcome.opportunity_score !== null && outcome.opportunity_score !== undefined)
    .map((outcome) => `${outcome.id}=${formatG(outcome.opportunity_score as number)}`)
    .join(", ");
  const parts = [
    `${group.length} outcomes on ${stepLabel} (${formatPercent(share)} of the job's outcomes)`,
    verdict !== null ? VERDICT_EXPLANATION[verdict] : "no verdict",
  ];
  if (scores) {
    parts.push(`scores: ${scores}`);
  } else {
    parts.push("no outcome in this group is scored");
  }
  if (inferred) {
    parts.push("the group was inferred from the outcomes, not named by the user");
  }
  return `${parts.join("; ")}.`;
}

function sharedObject(group: OutcomeLike[]): string | null {
  const phrases: string[] = [];
  for (const outcome of group) {
    const match = OBJECT_OF_CONTROL.exec(outcome.statement);
    if (match !== null) {
      const phrase = match[1].replace(/^[ .,;:]+|[ .,;:]+$/g, "");
      if (phrase) phrases.push(phrase.toLowerCase());
    }
  }
  if (phrases.length === 0) return null;
  const counts = new Map<string, number>();
  for (const phrase of phrases) counts.set(phrase, (counts.get(phrase) ?? 0) + 1);
  const best = Math.max(...counts.values());
  const winners = [...counts.entries()]
    .filter(([, count]) => count === best)
    .map(([phrase]) => phrase)
    .sort();
  return winners.length === 1 ? winners[0] : null;
}

/** Python's `f"{value:g}"` for the values this module produces. */
export function formatG(value: number): string {
  if (Number.isInteger(value)) return String(value);
  return Number(value.toPrecision(6)).toString();
}

/** Python's `f"{share:.0%}"`. */
function formatPercent(share: number): string {
  return `${Math.round(share * 100)}%`;
}

/** Python's `round(value, 2)` (half to even) on non-negative values. */
function roundHalfEven(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  let rounded: number;
  if (Math.abs(diff - 0.5) < 1e-9) {
    rounded = floor % 2 === 0 ? floor : floor + 1;
  } else {
    rounded = Math.round(scaled);
  }
  return rounded / factor;
}
