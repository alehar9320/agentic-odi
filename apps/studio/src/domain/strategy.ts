/**
 * TS port of `agentic_odi_core.strategy` (stage 6), pure and I/O-free.
 *
 * Source: `packages/core/src/agentic_odi_core/strategy.py` (`propose_strategy`
 * and everything it calls). Pinned by
 * `packages/core/tests/fixtures/strategy.json`, generated from Python by
 * `scripts/export_domain_fixtures.py strategy`; `strategy.test.ts` replays it.
 */

import {
  classifyOpportunity,
  formatG,
  type JobLike,
  type OutcomeLike,
  type Segment,
  type SegmentBasis,
} from "./segmentation";
import { uuid5 } from "./uuid5";

export type StrategyKind = "differentiated" | "disruptive" | "new_market";

const FULL_SERVICE_IMPORTANCE = 8;

const KINDS: StrategyKind[] = ["differentiated", "disruptive", "new_market"];

export interface RejectedPath {
  kind: StrategyKind;
  why: string;
}

export interface Strategy {
  id: string;
  kind: StrategyKind;
  segment_id: string | null;
  basis: SegmentBasis;
  thesis: string;
  bets: string[];
  rejected: RejectedPath[];
}

type BuildResult = [StrategyKind, string, string[], string | null];

function scored(outcome: OutcomeLike): boolean {
  return outcome.importance !== null && outcome.importance !== undefined
    && outcome.satisfaction !== null && outcome.satisfaction !== undefined;
}

function underservedOutcomes(outcomes: OutcomeLike[]): OutcomeLike[] {
  return outcomes.filter(
    (outcome) => scored(outcome) && classifyOpportunity(outcome.opportunity_score) === "underserved",
  );
}

function servedOutcomes(outcomes: OutcomeLike[]): OutcomeLike[] {
  return outcomes.filter(
    (outcome) => scored(outcome) && classifyOpportunity(outcome.opportunity_score) !== "underserved",
  );
}

function statement(outcome: OutcomeLike | null | undefined): string {
  if (outcome === null || outcome === undefined) return "an outcome with no score yet";
  const score =
    outcome.opportunity_score === null || outcome.opportunity_score === undefined
      ? "unscored"
      : formatG(outcome.opportunity_score);
  return `"${outcome.statement}" (${outcome.id}, score ${score})`;
}

interface Facts {
  segments: Segment[];
  jobs: JobLike[];
  outcomes: OutcomeLike[];
  outcomesByJob: Map<string, OutcomeLike[]>;
  underserved: Segment[];
  overserved: Segment[];
  orphans: OutcomeLike[];
}

function factsOf(segments: Segment[], jobs: JobLike[], outcomes: OutcomeLike[]): Facts {
  const knownJobs = new Set(jobs.map((job) => job.id));
  const knownOutcomes = new Set(outcomes.map((outcome) => outcome.id));
  const outcomesByJob = new Map<string, OutcomeLike[]>();
  for (const job of jobs) {
    outcomesByJob.set(
      job.id,
      outcomes.filter((outcome) => outcome.job_id === job.id),
    );
  }
  return {
    segments,
    jobs,
    outcomes,
    outcomesByJob,
    underserved: segments.filter(
      (segment) => segment.verdict === "underserved" && segment.outcome_ids.length > 0,
    ),
    overserved: segments.filter(
      (segment) =>
        segment.verdict === "overserved" &&
        segment.outcome_ids.length > 0 &&
        segment.outcome_ids.some((id) => knownOutcomes.has(id)),
    ),
    orphans: outcomes.filter((outcome) => !knownJobs.has(outcome.job_id)),
  };
}

function gap(facts: Facts, segment: Segment): OutcomeLike[] {
  const owned = facts.outcomesByJob.get(segment.job_id ?? "") ?? [];
  const underserved = underservedOutcomes(owned);
  return underserved.filter((outcome) => segment.outcome_ids.includes(outcome.id));
}

function differentiated(facts: Facts): BuildResult | null {
  for (const segment of facts.underserved) {
    const jobOutcomes = facts.outcomesByJob.get(segment.job_id ?? "") ?? [];
    const served = servedOutcomes(jobOutcomes);
    if (served.length === 0) continue;
    const segmentGap = gap(facts, segment);
    const resolved =
      segmentGap.length > 0
        ? segmentGap
        : facts.outcomes.filter((outcome) => outcome.id === segment.outcome_ids[0]);
    const target = resolved[0] ?? null;
    const thesis =
      `${segment.people} are underserved on ${statement(target)} while the same job is ` +
      `already served on ${statement(served[0])}. Improve the existing product against the ` +
      "gap instead of building a second one: the job is the same, the unmet need is not.";
    const bets = resolved
      .slice(0, 3)
      .map((outcome) => `Build against ${statement(outcome)} for ${segment.people}`);
    return ["differentiated", thesis, bets, segment.id];
  }
  return null;
}

function disruptive(facts: Facts): BuildResult | null {
  for (const segment of facts.overserved) {
    const owned = facts.outcomes.filter((outcome) => segment.outcome_ids.includes(outcome.id));
    if (owned.length === 0) continue;
    const top = owned[0];
    const heavy = owned.filter((outcome) => (outcome.importance ?? 0) >= FULL_SERVICE_IMPORTANCE);
    const caveat =
      heavy.length > 0
        ? `${heavy.length} of these outcomes is rated at or above ` +
          `${formatG(FULL_SERVICE_IMPORTANCE)} importance, which weakens the case: this reads as a ` +
          "full-service purchase, and a cheaper offer would take something they rely on."
        : "Nothing here is a full-service purchase, so a simpler offer does not have to " +
          "promise less of what they already rely on.";
    const thesis =
      `${segment.people} already get ${statement(top)} and are not asking for more. The way to ` +
      `win this segment is a lower-cost, simpler offer that does the same job with fewer ` +
      `moving parts. ${caveat}`;
    const bets = owned
      .slice(0, 3)
      .map((outcome) => `Price a stripped-down version that still delivers ${statement(outcome)}`);
    return ["disruptive", thesis, bets, segment.id];
  }
  return null;
}

function newMarket(facts: Facts): BuildResult | null {
  if (facts.orphans.length === 0) return null;
  const named = facts.orphans.slice(0, 3).map((outcome) => statement(outcome)).join(", ");
  const thesis =
    `${facts.orphans.length} outcome(s) map to no job in the store: ${named}. This store ` +
    "holds no record of a served job for them, so the bet is a new market rather than " +
    "a better version of an existing product.";
  const bets = facts.orphans
    .slice(0, 3)
    .map((outcome) => `Define the job behind ${statement(outcome)} before scoring anything against it`);
  return ["new_market", thesis, bets, null];
}

const BUILDERS: ((facts: Facts) => BuildResult | null)[] = [differentiated, disruptive, newMarket];

function rejectedReason(kind: StrategyKind, facts: Facts): string {
  if (kind === "differentiated") {
    if (facts.underserved.length === 0) {
      return "no segment is underserved, so there is nothing for an existing product to improve against";
    }
    const anyServed = facts.underserved.some(
      (segment) => servedOutcomes(facts.outcomesByJob.get(segment.job_id ?? "") ?? []).length > 0,
    );
    if (!anyServed) {
      return (
        "the underserved segments sit on jobs with no served outcomes, so there is no " +
        "existing product to differentiate from"
      );
    }
    return "another path has stronger evidence right now";
  }
  if (kind === "disruptive") {
    if (facts.overserved.length === 0) {
      return (
        `none of the ${facts.segments.length} segment(s) is overserved, so a low-cost offer ` +
        "has nobody to win"
      );
    }
    return "an underserved segment is the better place to spend";
  }
  if (facts.orphans.length > 0) {
    return "orphaned outcomes exist, but another path has stronger evidence right now";
  }
  return (
    "every outcome maps to a job already in the store, so there is no job that is entirely " +
    "unaddressed"
  );
}

export function proposeStrategy(
  segments: Segment[],
  jobs: JobLike[],
  outcomes: OutcomeLike[],
): Strategy | null {
  const facts = factsOf(segments, jobs, outcomes);
  for (const build of BUILDERS) {
    const chosen = build(facts);
    if (chosen === null) continue;
    const [kind, thesis, bets, segmentId] = chosen;
    const chosenSegment = segments.find((item) => item.id === segmentId) ?? null;
    return {
      id: uuid5(`strategy|${kind}|${segmentId ?? ""}`),
      kind,
      segment_id: segmentId,
      basis: chosenSegment !== null ? chosenSegment.basis : "job_step_inference",
      thesis,
      bets,
      rejected: KINDS.filter((other) => other !== kind).map((other) => ({
        kind: other,
        why: rejectedReason(other, facts),
      })),
    };
  }
  return null;
}
