/**
 * Pure browser port of `packages/core/src/agentic_odi_core/strategy.py`:
 * `propose_strategy`. It reads the segments, jobs and outcomes it is given and
 * returns the one strategy the evidence supports (or `null`), with the two
 * rejected paths and their reasons. No I/O, no model calls, no randomness.
 *
 * The Python function is the source of truth; `scripts/export_domain_fixtures.py`
 * pins this port against its output.
 */

import {
  classifyOpportunity,
  type DomainJob,
  type DomainOutcome,
  type SegmentBasis,
  type SegmentResult,
  type SegmentVerdict,
  uuid5Oid,
} from "./segmentation";

export type StrategyKind = "differentiated" | "disruptive" | "new_market";

export interface RejectedPath {
  kind: StrategyKind;
  why: string;
}

export interface StrategyResult {
  id: string;
  kind: StrategyKind;
  segment_id: string | null;
  basis: SegmentBasis;
  thesis: string;
  bets: string[];
  rejected: RejectedPath[];
}

/** The importance at which a low-cost offer starts looking wrong. */
const FULL_SERVICE_IMPORTANCE = 8;

const KIND_ORDER: readonly StrategyKind[] = ["differentiated", "disruptive", "new_market"];

interface Facts {
  segments: readonly SegmentResult[];
  outcomes: readonly DomainOutcome[];
  outcomesByJob: Map<string, DomainOutcome[]>;
  underserved: SegmentResult[];
  overserved: SegmentResult[];
  orphans: DomainOutcome[];
}

function scored(outcome: DomainOutcome): boolean {
  return outcome.importance !== null && outcome.importance !== undefined
    && outcome.satisfaction !== null && outcome.satisfaction !== undefined;
}

function underservedOutcomes(outcomes: readonly DomainOutcome[]): DomainOutcome[] {
  return outcomes.filter(
    (o) => scored(o) && classifyOpportunity(o.opportunity_score) === "underserved",
  );
}

/** Outcomes the market already gets: scored, and nothing above the line. */
function servedOutcomes(outcomes: readonly DomainOutcome[]): DomainOutcome[] {
  return outcomes.filter(
    (o) => scored(o) && classifyOpportunity(o.opportunity_score) !== "underserved",
  );
}

function statement(outcome: DomainOutcome | null | undefined): string {
  if (!outcome) return "an outcome with no score yet";
  const score =
    outcome.opportunity_score === null || outcome.opportunity_score === undefined
      ? "unscored"
      : String(outcome.opportunity_score);
  return `"${outcome.statement}" (${outcome.id}, score ${score})`;
}

function factsOf(
  segments: readonly SegmentResult[],
  jobs: readonly DomainJob[],
  outcomes: readonly DomainOutcome[],
): Facts {
  const known = new Set(jobs.map((job) => job.id));
  const knownOutcomes = new Set(outcomes.map((outcome) => outcome.id));
  const outcomesByJob = new Map<string, DomainOutcome[]>();
  for (const job of jobs) {
    outcomesByJob.set(job.id, outcomes.filter((o) => o.job_id === job.id));
  }
  const hasMembers = (segment: SegmentResult): boolean => segment.outcome_ids.length > 0;
  return {
    segments,
    outcomes,
    outcomesByJob,
    underserved: segments.filter(
      (segment) => segment.verdict === "underserved" && hasMembers(segment),
    ),
    overserved: segments.filter(
      (segment) =>
        segment.verdict === "overserved"
        && hasMembers(segment)
        && segment.outcome_ids.some((id) => knownOutcomes.has(id)),
    ),
    orphans: outcomes.filter((outcome) => !known.has(outcome.job_id)),
  };
}

function gap(facts: Facts, segment: SegmentResult): DomainOutcome[] {
  const owned = facts.outcomesByJob.get(segment.job_id ?? "") ?? [];
  const underserved = underservedOutcomes(owned);
  return underserved.filter((o) => segment.outcome_ids.includes(o.id));
}

interface Chosen {
  kind: StrategyKind;
  thesis: string;
  bets: string[];
  segmentId: string | null;
}

function differentiated(facts: Facts): Chosen | null {
  for (const segment of facts.underserved) {
    const jobOutcomes = facts.outcomesByJob.get(segment.job_id ?? "") ?? [];
    const served = servedOutcomes(jobOutcomes);
    if (served.length === 0) continue;
    const gapped = gap(facts, segment).length
      ? gap(facts, segment)
      : facts.outcomes.filter((o) => o.id === segment.outcome_ids[0]);
    const target = gapped[0] ?? null;
    return {
      kind: "differentiated",
      thesis:
        `${segment.people} are underserved on ${statement(target)} while the same job is ` +
        `already served on ${statement(served[0])}. Improve the existing product against the ` +
        "gap instead of building a second one: the job is the same, the unmet need is not.",
      bets: gapped.slice(0, 3).map((o) => `Build against ${statement(o)} for ${segment.people}`),
      segmentId: segment.id,
    };
  }
  return null;
}

function disruptive(facts: Facts): Chosen | null {
  for (const segment of facts.overserved) {
    const owned = facts.outcomes.filter((o) => segment.outcome_ids.includes(o.id));
    if (owned.length === 0) continue;
    const top = owned[0];
    const heavy = owned.filter((o) => (o.importance ?? 0) >= FULL_SERVICE_IMPORTANCE);
    const caveat = heavy.length
      ? `${heavy.length} of these outcomes is rated at or above ${FULL_SERVICE_IMPORTANCE} ` +
        "importance, which weakens the case: this reads as a full-service purchase, and a " +
        "cheaper offer would take something they rely on."
      : "Nothing here is a full-service purchase, so a simpler offer does not have to " +
        "promise less of what they already rely on.";
    return {
      kind: "disruptive",
      thesis:
        `${segment.people} already get ${statement(top)} and are not asking for more. The way to ` +
        "win this segment is a lower-cost, simpler offer that does the same job with fewer " +
        `moving parts. ${caveat}`,
      bets: owned
        .slice(0, 3)
        .map((o) => `Price a stripped-down version that still delivers ${statement(o)}`),
      segmentId: segment.id,
    };
  }
  return null;
}

function newMarket(facts: Facts): Chosen | null {
  if (facts.orphans.length === 0) return null;
  const named = facts.orphans.slice(0, 3).map((o) => statement(o)).join(", ");
  return {
    kind: "new_market",
    thesis:
      `${facts.orphans.length} outcome(s) map to no job in the store: ${named}. This store ` +
      "holds no record of a served job for them, so the bet is a new market rather than " +
      "a better version of an existing product.",
    bets: facts.orphans
      .slice(0, 3)
      .map((o) => `Define the job behind ${statement(o)} before scoring anything against it`),
    segmentId: null,
  };
}

function rejectedReason(kind: StrategyKind, facts: Facts): string {
  if (kind === "differentiated") {
    if (facts.underserved.length === 0) {
      return "no segment is underserved, so there is nothing for an existing product to improve against";
    }
    const hasServedJob = facts.underserved.some(
      (segment) => servedOutcomes(facts.outcomesByJob.get(segment.job_id ?? "") ?? []).length > 0,
    );
    if (!hasServedJob) {
      return "the underserved segments sit on jobs with no served outcomes, so there is no existing product to differentiate from";
    }
    return "another path has stronger evidence right now";
  }
  if (kind === "disruptive") {
    if (facts.overserved.length === 0) {
      return `none of the ${facts.segments.length} segment(s) is overserved, so a low-cost offer has nobody to win`;
    }
    return "an underserved segment is the better place to spend";
  }
  if (facts.orphans.length > 0) {
    return "orphaned outcomes exist, but another path has stronger evidence right now";
  }
  return "every outcome maps to a job already in the store, so there is no job that is entirely unaddressed";
}

const BUILDERS = [differentiated, disruptive, newMarket] as const;

/**
 * Return the one strategy the evidence supports, or `null`.
 *
 * `null` is the honest answer when no path has evidence behind it; inventing a
 * bet is the fabrication this stage exists to avoid. Exactly one kind is
 * recommended, and `rejected` carries the other two with reasons.
 */
export function proposeStrategy(
  segments: readonly SegmentResult[],
  jobs: readonly DomainJob[],
  outcomes: readonly DomainOutcome[],
): StrategyResult | null {
  const facts = factsOf(segments, jobs, outcomes);
  for (const build of BUILDERS) {
    const chosen = build(facts);
    if (!chosen) continue;
    const chosenSegment = segments.find((item) => item.id === chosen.segmentId) ?? null;
    return {
      id: uuid5Oid(`strategy|${chosen.kind}|${chosen.segmentId ?? ""}`),
      kind: chosen.kind,
      segment_id: chosen.segmentId,
      basis: chosenSegment ? chosenSegment.basis : "job_step_inference",
      thesis: chosen.thesis,
      bets: chosen.bets,
      rejected: KIND_ORDER.filter((kind) => kind !== chosen.kind).map((kind) => ({
        kind,
        why: rejectedReason(kind, facts),
      })),
    };
  }
  return null;
}
