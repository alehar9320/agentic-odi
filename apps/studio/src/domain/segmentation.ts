/**
 * Pure browser port of `packages/core/src/agentic_odi_core/segmentation.py`:
 * `segment_verdict` (as `segmentVerdict`) and `OutcomeClusterStrategy` (as
 * `clusterStrategy`). No I/O, no model calls, no randomness — callers pass the
 * inputs in, so the same canvas always yields the same segments.
 *
 * The Python functions are the source of truth; `scripts/export_domain_fixtures.py`
 * pins this port against their output over six canvases.
 */

export type OpportunitySegment = "underserved" | "appropriate" | "overserved" | "unscored";
export type SegmentVerdict = "underserved" | "overserved" | "appropriately_served";
export type SegmentBasis = "job_step_inference" | "research_evidence";

export interface DomainJob {
  id: string;
  name?: string | null;
  description?: string | null;
}

export interface DomainStep {
  id: string;
  job_id: string;
  name: string;
  order: number;
}

export interface DomainOutcome {
  id: string;
  job_id: string;
  step_id?: string | null;
  statement: string;
  importance?: number | null;
  satisfaction?: number | null;
  opportunity_score?: number | null;
}

export interface SegmentResult {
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

/** The outcome count at which a cluster is treated as fully evidenced. */
const FULL_EVIDENCE_COUNT = 4;

/** A group of one is a hypothesis, not a segment. */
export const MIN_OUTCOMES_PER_SEGMENT = 2;

/** Mirrors `evaluation.UNDERSERVED_SCORE`. */
const UNDERSERVED_SCORE = 10;

const OBJECT_OF_CONTROL =
  /\bthe\s+(.+?)(?:\s+(?:when|while|before|after|during|if|as)\b|$)/i;

const VERDICT_EXPLANATION: Record<SegmentVerdict, string> = {
  underserved: `underserved: at least one outcome scores above ${UNDERSERVED_SCORE}`,
  overserved: "overserved: satisfaction is at or above importance everywhere",
  appropriately_served: "appropriately served: scored, and nothing above the line",
};

function isFiniteNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function classifyOpportunity(score: number | null | undefined): OpportunitySegment {
  if (!isFiniteNumber(score)) return "unscored";
  if (score > UNDERSERVED_SCORE) return "underserved";
  if (score === UNDERSERVED_SCORE) return "appropriate";
  return "overserved";
}

function scored(outcome: DomainOutcome): boolean {
  return outcome.importance !== null && outcome.importance !== undefined
    && outcome.satisfaction !== null && outcome.satisfaction !== undefined;
}

/**
 * Classify a segment by the opportunity scores of its outcomes.
 *
 * Underserved — at least one outcome above the > 10 threshold.
 * Overserved — every outcome has satisfaction at or above importance.
 * Appropriately served — every outcome is scored, and none is above 10.
 * null — any outcome is unscored, or there are none at all.
 */
export function segmentVerdict(outcomes: readonly DomainOutcome[]): SegmentVerdict | null {
  if (outcomes.length === 0 || !outcomes.every(scored)) return null;
  if (outcomes.some((o) => classifyOpportunity(o.opportunity_score) === "underserved")) {
    return "underserved";
  }
  if (
    outcomes.every(
      (o) =>
        o.satisfaction !== null && o.satisfaction !== undefined
        && o.importance !== null && o.importance !== undefined
        && o.satisfaction >= o.importance,
    )
  ) {
    return "overserved";
  }
  return "appropriately_served";
}

export interface ClusterOptions {
  steps?: readonly DomainStep[];
  people?: string | null;
  evidencedOutcomeIds?: ReadonlySet<string>;
}

function stripEnds(value: string): string {
  return value.replace(/^[\s.,;:]+/, "").replace(/[\s.,;:]+$/, "");
}

/** The object of control most of the statements share, if a single one does. */
function sharedObject(group: readonly DomainOutcome[]): string | null {
  const phrases: string[] = [];
  for (const outcome of group) {
    const match = OBJECT_OF_CONTROL.exec(outcome.statement);
    if (match) {
      const phrase = stripEnds(match[1] ?? "");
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

function peopleFor(
  group: readonly DomainOutcome[],
  supplied: string | null | undefined,
): [string, boolean] {
  const named = (supplied ?? "").trim();
  if (named) return [named, false];
  const shared = sharedObject(group);
  if (shared === null) return ["the people this job describes", true];
  return [`the people working on the ${shared}`, true];
}

function formatScore(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : String(value);
}

function formatShare(share: number): string {
  return `${Math.round(share * 100)}%`;
}

function rationale(
  verdict: SegmentVerdict | null,
  group: readonly DomainOutcome[],
  stepLabel: string,
  inferred: boolean,
  share: number,
): string {
  const scores = group
    .filter((o) => o.opportunity_score !== null && o.opportunity_score !== undefined)
    .map((o) => `${o.id}=${formatScore(o.opportunity_score)}`)
    .join(", ");
  const parts = [
    `${group.length} outcomes on ${stepLabel} (${formatShare(share)} of the job's outcomes)`,
    verdict ? VERDICT_EXPLANATION[verdict] : "no verdict",
  ];
  if (scores) parts.push(`scores: ${scores}`);
  else parts.push("no outcome in this group is scored");
  if (inferred) parts.push("the group was inferred from the outcomes, not named by the user");
  return `${parts.join("; ")}.`;
}

function byStep(outcomes: readonly DomainOutcome[]): Array<[string | null, DomainOutcome[]]> {
  const groups = new Map<string | null, DomainOutcome[]>();
  for (const outcome of outcomes) {
    const key = outcome.step_id ?? null;
    const bucket = groups.get(key);
    if (bucket) bucket.push(outcome);
    else groups.set(key, [outcome]);
  }
  return [...groups.entries()];
}

function buildSegment(
  job: DomainJob,
  stepId: string | null,
  group: DomainOutcome[],
  jobOutcomes: DomainOutcome[],
  options: ClusterOptions,
): SegmentResult {
  const step = (options.steps ?? []).find((s) => s.id === stepId && s.job_id === job.id) ?? null;
  const stepLabel = step ? step.name : "the job as a whole";
  const verdict = segmentVerdict(group);
  const [people, inferred] = peopleFor(group, options.people);
  const label = step ? step.name : (job.name ?? "");
  const share = jobOutcomes.length ? group.length / jobOutcomes.length : 1;
  const size = Math.min(group.length / FULL_EVIDENCE_COUNT, 1);
  const evidenced = options.evidencedOutcomeIds ?? new Set<string>();
  const basis: SegmentBasis =
    !inferred && group.every((o) => evidenced.has(o.id))
      ? "research_evidence"
      : "job_step_inference";
  return {
    id: uuid5Oid(`segment|${job.id}|${stepId ?? ""}`),
    job_id: job.id,
    name: `${people}, ${label}`,
    people,
    people_inferred: inferred,
    basis,
    job_statement: job.description || (job.name ?? ""),
    outcome_ids: group.map((o) => o.id),
    verdict,
    rationale: rationale(verdict, group, stepLabel, inferred, share),
    confidence: Math.round((0.5 * share + 0.5 * size) * 100) / 100,
  };
}

/**
 * Group a job's outcomes by the step they attach to, keeping groups with at
 * least `MIN_OUTCOMES_PER_SEGMENT` members. Mirrors `OutcomeClusterStrategy`.
 */
export function clusterStrategy(
  jobs: readonly DomainJob[],
  outcomes: readonly DomainOutcome[],
  options: ClusterOptions = {},
): SegmentResult[] {
  const segments: SegmentResult[] = [];
  for (const job of jobs) {
    const jobOutcomes = outcomes.filter((o) => o.job_id === job.id);
    for (const [stepId, group] of byStep(jobOutcomes)) {
      if (group.length < MIN_OUTCOMES_PER_SEGMENT) continue;
      segments.push(buildSegment(job, stepId, group, jobOutcomes, options));
    }
  }
  return segments;
}

const NAMESPACE_OID = "6ba7b812-9dad-11d1-80b4-00c04fd430c8";

function sha1Bytes(bytes: Uint8Array): Uint8Array {
  const bitLength = bytes.length * 8;
  const padded = new Uint8Array(((bytes.length + 9 + 63) >> 6) << 6);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(padded.length - 8, Math.floor(bitLength / 0x100000000));
  view.setUint32(padded.length - 4, bitLength >>> 0);
  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;
  const w = new Uint32Array(80);
  for (let i = 0; i < padded.length; i += 64) {
    for (let j = 0; j < 16; j++) w[j] = view.getUint32(i + j * 4);
    for (let j = 16; j < 80; j++) {
      const n = w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16];
      w[j] = ((n << 1) | (n >>> 31)) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    for (let j = 0; j < 80; j++) {
      let f: number;
      let k: number;
      if (j < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (j < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (j < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const t = ((((a << 5) | (a >>> 27)) >>> 0) + f + e + k + w[j]) >>> 0;
      e = d;
      d = c;
      c = ((b << 30) | (b >>> 2)) >>> 0;
      b = a;
      a = t;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }
  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  [h0, h1, h2, h3, h4].forEach((h, i) => outView.setUint32(i * 4, h));
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** UUIDv5 in the OID namespace, matching Python's `uuid.uuid5(NAMESPACE_OID, name)`. */
export function uuid5Oid(name: string): string {
  const namespace = new Uint8Array(16);
  const nsHex = NAMESPACE_OID.replace(/-/g, "");
  for (let i = 0; i < 16; i++) namespace[i] = parseInt(nsHex.slice(i * 2, i * 2 + 2), 16);
  const nameBytes = new TextEncoder().encode(name);
  const input = new Uint8Array(namespace.length + nameBytes.length);
  input.set(namespace);
  input.set(nameBytes, namespace.length);
  const hash = sha1Bytes(input).slice(0, 16);
  hash[6] = (hash[6] & 0x0f) | 0x50;
  hash[8] = (hash[8] & 0x3f) | 0x80;
  const hex = bytesToHex(hash);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
