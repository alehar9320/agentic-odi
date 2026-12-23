/**
 * Port of `packages/core/src/agentic_odi_core/strategy.py` for the browser.
 *
 * Three paths, and the evidence decides which one is recommended: a
 * differentiated bet needs an underserved segment on a job already served
 * elsewhere, a disruptive bet needs an overserved segment, and a new-market bet
 * needs outcomes that map to no job in the store. The rejected paths keep the
 * reason they lost, because a recommendation without its alternatives is a
 * conclusion. `strategy.test.ts` pins this against
 * `packages/core/tests/fixtures/strategy.json`, generated from the Python
 * functions (#1291).
 */
import type { Job, Outcome, Strategy, StrategyKind } from "../types";
import type { LocalSegment } from "./segmentation";
import { classifyOpportunity } from "./segmentation";
import { uuid5Oid } from "./uuid5";

/** The importance at which a low-cost offer starts looking wrong. */
const FULL_SERVICE_IMPORTANCE = 8;

const KINDS: StrategyKind[] = ["differentiated", "disruptive", "new_market"];

export type LocalStrategy = Omit<Strategy, "created_at">;

interface Facts {
  segments: LocalSegment[];
  jobs: Job[];
  outcomes: Outcome[];
  outcomesByJob: Map<string, Outcome[]>;
  underserved: LocalSegment[];
  overserved: LocalSegment[];
  orphans: Outcome[];
}

function isScored(outcome: Outcome): boolean {
  return (
    outcome.importance !== null &&
    outcome.importance !== undefined &&
    outcome.satisfaction !== null &&
    outcome.satisfaction !== undefined
  );
}

function scoreOf(outcome: Outcome): number | null {
  return outcome.opportunity_score ?? null;
}

function isUnderserved(outcome: Outcome): boolean {
  return isScored(outcome) && classifyOpportunity(scoreOf(outcome)) === "underserved";
}

function underservedOutcomes(outcomes: Outcome[]): Outcome[] {
  return outcomes.filter(isUnderserved);
}

/** Outcomes the market already gets: scored, and nothing above the line. */
function servedOutcomes(outcomes: Outcome[]): Outcome[] {
  return outcomes.filter(
    (outcome) => isScored(outcome) && classifyOpportunity(scoreOf(outcome)) !== "underserved",
  );
}

function formatScore(value: number): string {
  if (Number.isInteger(value)) {
    return String(value);
  }
  return String(Number(value.toPrecision(6)));
}

function statement(outcome: Outcome | null): string {
  if (outcome === null) {
    return "an outcome with no score yet";
  }
  const score = scoreOf(outcome) === null ? "unscored" : formatScore(scoreOf(outcome) as number);
  return `"${outcome.statement ?? ""}" (${outcome.id ?? ""}, score ${score})`;
}

function factsOf(
  segments: LocalSegment[],
  jobs: Job[],
  outcomes: Outcome[],
): Facts {
  const known = new Set(jobs.map((job) => job.id));
  const knownOutcomes = new Set(outcomes.map((outcome) => outcome.id ?? ""));
  return {
    segments,
    jobs,
    outcomes,
    outcomesByJob: new Map(
      jobs.map((job) => [job.id, outcomes.filter((outcome) => outcome.job_id === job.id)]),
    ),
    underserved: segments.filter(
      (segment) => segment.verdict === "underserved" && segment.outcome_ids.length > 0,
    ),
    overserved: segments.filter(
      (segment) =>
        segment.verdict === "overserved" &&
        segment.outcome_ids.length > 0 &&
        segment.outcome_ids.some((outcomeId) => knownOutcomes.has(outcomeId)),
    ),
    orphans: outcomes.filter((outcome) => !known.has(outcome.job_id ?? "")),
  };
}

function gap(facts: Facts, segment: LocalSegment): Outcome[] {
  const owned = facts.outcomesByJob.get(segment.job_id ?? "") ?? [];
  const underserved = underservedOutcomes(owned);
  return underserved.filter((outcome) => segment.outcome_ids.includes(outcome.id ?? ""));
}

interface Chosen {
  kind: StrategyKind;
  thesis: string;
  bets: string[];
  segmentId: string | null;
}

/** The underserved segment whose job is already served elsewhere. */
function differentiated(facts: Facts): Chosen | null {
  for (const segment of facts.underserved) {
    const jobOutcomes = facts.outcomesByJob.get(segment.job_id ?? "") ?? [];
    const served = servedOutcomes(jobOutcomes);
    if (served.length === 0) {
      continue;
    }
    const unmet =
      gap(facts, segment).length > 0
        ? gap(facts, segment)
        : facts.outcomes.filter((outcome) => outcome.id === segment.outcome_ids[0]);
    const target = unmet[0] ?? null;
    const thesis =
      `${segment.people} are underserved on ${statement(target)} while the same job is ` +
      `already served on ${statement(served[0])}. Improve the existing product against the ` +
      "gap instead of building a second one: the job is the same, the unmet need is not.";
    const bets = unmet
      .slice(0, 3)
      .map((outcome) => `Build against ${statement(outcome)} for ${segment.people}`);
    return { kind: "differentiated", thesis, bets, segmentId: segment.id };
  }
  return null;
}

/** An overserved segment: they have the outcome and are not asking for more. */
function disruptive(facts: Facts): Chosen | null {
  for (const segment of facts.overserved) {
    const owned = facts.outcomes.filter((outcome) =>
      segment.outcome_ids.includes(outcome.id ?? ""),
    );
    if (owned.length === 0) {
      continue;
    }
    const top = owned[0];
    const heavy = owned.filter((outcome) => (outcome.importance ?? 0) >= FULL_SERVICE_IMPORTANCE);
    const caveat =
      heavy.length > 0
        ? `${heavy.length} of these outcomes is rated at or above ` +
          `${FULL_SERVICE_IMPORTANCE} importance, which weakens the case: this reads as a ` +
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
    return { kind: "disruptive", thesis, bets, segmentId: segment.id };
  }
  return null;
}

/** Outcomes that map to no job in the store: no served job is recorded here. */
function newMarket(facts: Facts): Chosen | null {
  if (facts.orphans.length === 0) {
    return null;
  }
  const named = facts.orphans.slice(0, 3).map(statement).join(", ");
  const thesis =
    `${facts.orphans.length} outcome(s) map to no job in the store: ${named}. This store ` +
    "holds no record of a served job for them, so the bet is a new market rather than " +
    "a better version of an existing product.";
  const bets = facts.orphans
    .slice(0, 3)
    .map((outcome) => `Define the job behind ${statement(outcome)} before scoring anything against it`);
  return { kind: "new_market", thesis, bets, segmentId: null };
}

const BUILDERS = [differentiated, disruptive, newMarket];

function rejectedReason(kind: StrategyKind, facts: Facts): string {
  if (kind === "differentiated") {
    if (facts.underserved.length === 0) {
      return (
        "no segment is underserved, so there is nothing for an existing product to " +
        "improve against"
      );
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

/**
 * Return the one strategy the evidence supports, or `null`.
 *
 * `null` is the honest answer when no path has evidence behind it: inventing a
 * bet is the fabrication this stage exists to avoid. Exactly one kind is
 * recommended, and `rejected` carries the other two with reasons.
 */
export function proposeStrategy(
  segments: LocalSegment[],
  jobs: Job[],
  outcomes: Outcome[],
): LocalStrategy | null {
  const facts = factsOf(segments, jobs, outcomes);
  for (const build of BUILDERS) {
    const chosen = build(facts);
    if (chosen === null) {
      continue;
    }
    const chosenSegment = segments.find((segment) => segment.id === chosen.segmentId) ?? null;
    return {
      id: uuid5Oid(`strategy|${chosen.kind}|${chosen.segmentId ?? ""}`),
      kind: chosen.kind,
      segment_id: chosen.segmentId,
      basis: chosenSegment?.basis ?? "job_step_inference",
      thesis: chosen.thesis,
      bets: chosen.bets,
      rejected: KINDS.filter((kind) => kind !== chosen.kind).map((kind) => ({
        kind,
        why: rejectedReason(kind, facts),
      })),
    };
  }
  return null;
}
