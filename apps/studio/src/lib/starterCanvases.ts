import type { AddOutcomePayload, CanvasData, Evidence, Job, Outcome, Step } from "../types";
import { isSimulatedCanvas } from "./canvasProvenance";
import { confidenceWeightedInputs, opportunityScore } from "./odi";
import { STARTER_REFERENCES, starterReferenceById, type StarterReference } from "./starterReferences";

/**
 * A starter canvas: the ODI work a borrowed reference implies, as data.
 *
 * Picking a starter reference should land a person on a live landscape, job map
 * and chat, so each curated reference carries one deterministic canvas. It is
 * always marked as seed data — `source: "seed"` plus a `starter_reference`
 * provenance reason — so `isSimulatedCanvas()` labels it and
 * `buildDecisionBrief()` excludes every row from a real decision. Evidence rows
 * summarise the published RFS context; none of them is a customer quote.
 */

/** Why the canvas is simulated, in the one vocabulary `canvasStatus()` reads. */
export const STARTER_CANVAS_REASON = "starter_reference";

/**
 * One fixed timestamp for every starter canvas, so two builds produce byte-equal
 * data and a snapshot test cannot flake on the clock.
 */
export const STARTER_CANVAS_GENERATED_AT = "2027-01-01T00:00:00.000Z";

/** The eight stages of the Universal Job Map, in order. */
export const STARTER_STEP_STAGES = [
  "Define",
  "Locate",
  "Prepare",
  "Confirm",
  "Execute",
  "Monitor",
  "Modify",
  "Conclude",
] as const;

interface OutcomeSpec {
  /** The direction of the statement: `time` or `likelihood`. */
  measure: "time" | "likelihood";
  /** What the outcome controls, in the customer's words. */
  object: string;
  /** The contextual clarifier that makes the statement testable. */
  context: string;
  importance: number;
  satisfaction: number;
}

interface CanvasSpec {
  /** The work the job does, as a verb phrase the step names complete. */
  work: string;
  outcomes: OutcomeSpec[];
}

/**
 * One spec per curated reference, keyed by the reference id. The scores are
 * illustrative and chosen to give every canvas a mix of underserved,
 * appropriately served and over-served outcomes, so the landscape has something
 * to rank on the first look.
 */
const CANVAS_SPECS: Record<string, CanvasSpec> = {
  "REF-yc-rfs-hourly-expert": {
    work: "hand specialist work to a non-credentialed worker with AI",
    outcomes: [
      {
        measure: "time",
        object: "reach expert-level output",
        context: "when the worker has never held the credential",
        importance: 9,
        satisfaction: 3,
      },
      {
        measure: "likelihood",
        object: "of shipping work a specialist has to redo",
        context: "when the AI reviews it first",
        importance: 8,
        satisfaction: 4,
      },
      {
        measure: "time",
        object: "onboard a new worker to billable work",
        context: "when the role used to require a licence",
        importance: 8,
        satisfaction: 5,
      },
      {
        measure: "likelihood",
        object: "of missing a compliance requirement",
        context: "in benefits, taxes or claims",
        importance: 10,
        satisfaction: 10,
      },
      {
        measure: "time",
        object: "review a worker's output for quality",
        context: "before it reaches the customer",
        importance: 6,
        satisfaction: 8,
      },
      {
        measure: "likelihood",
        object: "of losing the customer over an expert mistake",
        context: "in the first month of a pilot",
        importance: 5,
        satisfaction: 7,
      },
    ],
  },
  "REF-yc-rfs-plaid-for-benefits": {
    work: "prove income and residency once for public benefits",
    outcomes: [
      {
        measure: "time",
        object: "verify an applicant's income",
        context: "when three programs ask for it separately",
        importance: 9,
        satisfaction: 2,
      },
      {
        measure: "likelihood",
        object: "of an applicant abandoning the application",
        context: "while re-submitting the same documents",
        importance: 9,
        satisfaction: 3,
      },
      {
        measure: "time",
        object: "turn a verified record into an approval decision",
        context: "at each agency's own portal",
        importance: 8,
        satisfaction: 4,
      },
      {
        measure: "likelihood",
        object: "of accepting a forged document",
        context: "when the record is pulled from the source",
        importance: 10,
        satisfaction: 10,
      },
      {
        measure: "time",
        object: "answer a caseworker's eligibility question",
        context: "without a manual document check",
        importance: 6,
        satisfaction: 7,
      },
      {
        measure: "likelihood",
        object: "of the same fact being re-checked twice",
        context: "across two agencies",
        importance: 5,
        satisfaction: 6,
      },
    ],
  },
  "REF-yc-rfs-ai-for-city-hall": {
    work: "check a permit application against the code",
    outcomes: [
      {
        measure: "time",
        object: "review a submitted drawing set",
        context: "before the first correction letter goes out",
        importance: 9,
        satisfaction: 2,
      },
      {
        measure: "likelihood",
        object: "of a reviewer missing a code violation",
        context: "in a backlog of nineteen thousand jurisdictions",
        importance: 9,
        satisfaction: 3,
      },
      {
        measure: "time",
        object: "issue a permit after the final inspection",
        context: "when every check is already recorded",
        importance: 8,
        satisfaction: 4,
      },
      {
        measure: "likelihood",
        object: "of a correction letter being wrong",
        context: "when the reviewer works from the current code",
        importance: 10,
        satisfaction: 10,
      },
      {
        measure: "time",
        object: "answer a 311 request",
        context: "without routing it to a person",
        importance: 6,
        satisfaction: 8,
      },
      {
        measure: "likelihood",
        object: "of the same drawing being checked twice",
        context: "by two reviewers",
        importance: 5,
        satisfaction: 7,
      },
    ],
  },
  "REF-yc-rfs-llms-that-write-well": {
    work: "write a paragraph that keeps a human voice",
    outcomes: [
      {
        measure: "time",
        object: "edit a generated paragraph into publishable prose",
        context: "when the house voice is already set",
        importance: 9,
        satisfaction: 3,
      },
      {
        measure: "likelihood",
        object: "of a reader noticing the text was generated",
        context: "in a first-person essay",
        importance: 9,
        satisfaction: 4,
      },
      {
        measure: "time",
        object: "evaluate a draft against a writer's own samples",
        context: "before choosing a model",
        importance: 7,
        satisfaction: 5,
      },
      {
        measure: "likelihood",
        object: "of losing the author's rhythm across a long piece",
        context: "when the outline is already theirs",
        importance: 10,
        satisfaction: 10,
      },
      {
        measure: "time",
        object: "rewrite a passage for a different audience",
        context: "without flattening the voice",
        importance: 6,
        satisfaction: 8,
      },
      {
        measure: "likelihood",
        object: "of repeating the same phrasing twice",
        context: "in one page",
        importance: 4,
        satisfaction: 6,
      },
    ],
  },
  "REF-yc-rfs-air-gapped-economy": {
    work: "run a frontier model inside a regulated network",
    outcomes: [
      {
        measure: "time",
        object: "get a model approved for an on-prem deployment",
        context: "when procurement owns the security review",
        importance: 9,
        satisfaction: 2,
      },
      {
        measure: "likelihood",
        object: "of failing a security questionnaire",
        context: "before the pilot starts",
        importance: 9,
        satisfaction: 3,
      },
      {
        measure: "time",
        object: "update the model without an internet connection",
        context: "inside a customer's own building",
        importance: 8,
        satisfaction: 4,
      },
      {
        measure: "likelihood",
        object: "of data leaving the customer's network",
        context: "during inference",
        importance: 10,
        satisfaction: 10,
      },
      {
        measure: "time",
        object: "prove to an auditor where the model runs",
        context: "after an incident review",
        importance: 6,
        satisfaction: 7,
      },
      {
        measure: "likelihood",
        object: "of the deployment drifting from the approved build",
        context: "between two audits",
        importance: 5,
        satisfaction: 7,
      },
    ],
  },
  "REF-yc-rfs-own-your-intelligence": {
    work: "improve an open model on a company's own workflows",
    outcomes: [
      {
        measure: "time",
        object: "turn a workflow into a training set",
        context: "when the logs already exist",
        importance: 9,
        satisfaction: 2,
      },
      {
        measure: "likelihood",
        object: "of shipping a model regression",
        context: "after a fine-tune",
        importance: 9,
        satisfaction: 3,
      },
      {
        measure: "time",
        object: "evaluate an open model against the rented one",
        context: "on the company's own tasks",
        importance: 8,
        satisfaction: 5,
      },
      {
        measure: "likelihood",
        object: "of losing the model when the vendor changes terms",
        context: "once the weights are owned",
        importance: 10,
        satisfaction: 10,
      },
      {
        measure: "time",
        object: "retrain on new business data",
        context: "without an external dependency",
        importance: 6,
        satisfaction: 8,
      },
      {
        measure: "likelihood",
        object: "of the eval set going stale",
        context: "as the business changes",
        importance: 5,
        satisfaction: 6,
      },
    ],
  },
};

function stepsFor(reference: StarterReference, work: string): Step[] {
  const names = [
    `Define what "done" means for ${work}`,
    `Locate the inputs ${work} needs`,
    `Prepare those inputs before ${work}`,
    `Confirm the inputs are right for ${work}`,
    `Execute ${work}`,
    `Monitor ${work} as it runs`,
    `Modify ${work} when something changes`,
    `Conclude ${work} and hand off the result`,
  ];
  return names.map((name, index) => ({
    id: `${reference.id}-STP-${index + 1}`,
    job_id: `${reference.id}-JOB`,
    name,
    order: index + 1,
  }));
}

function statementFor(spec: OutcomeSpec): string {
  if (spec.measure === "likelihood") {
    const object = spec.object.replace(/^of\s+/, "");
    return `Minimize the likelihood of ${object} ${spec.context}`;
  }
  return `Minimize the time it takes to ${spec.object} ${spec.context}`;
}

function outcomesFor(reference: StarterReference, specs: OutcomeSpec[]): Outcome[] {
  return specs.map((spec, index) => ({
    id: `${reference.id}-O-${index + 1}`,
    job_id: `${reference.id}-JOB`,
    statement: statementFor(spec),
    importance: spec.importance,
    satisfaction: spec.satisfaction,
    opportunity_score: opportunityScore(spec.importance, spec.satisfaction),
  }));
}

function evidenceFor(reference: StarterReference): Evidence[] {
  const jobId = `${reference.id}-JOB`;
  const sourceName = `YC RFS (${reference.source.batch})`;
  const rows: Array<{ name: string; content: string }> = [
    { name: "What the RFS asks for", content: `${reference.title} — ${reference.tagline}` },
    { name: "Why it is hard today", content: reference.introAnswers.friction ?? "" },
    { name: "Who feels it", content: reference.introAnswers.customer ?? "" },
  ];
  return rows.map((row, index) => ({
    id: `${reference.id}-E-${index + 1}`,
    source_name: sourceName,
    source_kind: "demo",
    item_type: "note",
    name: row.name,
    content: `${row.content} (starter context from the published RFS, not a customer quote.)`,
    url: reference.source.url,
    job_id: jobId,
    step_id: null,
    outcome_id: null,
    confidence: "claimed",
  }));
}

/**
 * The starter canvas for one curated reference, or `null` for an id this build
 * does not know. Deterministic: same input, same bytes, no clock and no
 * randomness, so the loader can compare canvases and a test can pin them.
 */
export function starterCanvasFor(referenceId: string): CanvasData | null {
  const reference = starterReferenceById(referenceId);
  const spec = reference ? CANVAS_SPECS[reference.id] : undefined;
  if (!reference || !spec) {
    return null;
  }
  const job: Job = {
    id: `${reference.id}-JOB`,
    name: reference.tagline,
    description: `${reference.title}. Starter canvas from ${reference.source.label}; sample data, never counted in a decision brief.`,
  };
  const steps = stepsFor(reference, spec.work);
  const outcomes = outcomesFor(reference, spec.outcomes);
  const evidence = evidenceFor(reference);
  return {
    jobs: [job],
    steps,
    outcomes,
    evidence,
    source: "seed",
    provenance: {
      kind: "seed",
      reason: STARTER_CANVAS_REASON,
      generated_at: STARTER_CANVAS_GENERATED_AT,
      reference_id: reference.id,
      record_counts: {
        jobs: 1,
        steps: steps.length,
        outcomes: outcomes.length,
        evidence: evidence.length,
      },
    },
  };
}

/**
 * Every record a starter canvas would write, as (kind, id) pairs — the same
 * shape `sampleRecordsForTour()` returns, so cleanup and export treat both
 * kinds of seed data the same way. Empty for an unknown id.
 */
export function starterRecordIdsFor(referenceId: string): Array<{
  kind: "evidence" | "outcome" | "step" | "job";
  id: string;
}> {
  const canvas = starterCanvasFor(referenceId);
  if (!canvas) {
    return [];
  }
  return [
    ...(canvas.evidence ?? []).map((row) => ({ kind: "evidence" as const, id: row.id })),
    ...canvas.outcomes.map((row) => ({ kind: "outcome" as const, id: row.id ?? "" })),
    ...canvas.steps.map((row) => ({ kind: "step" as const, id: row.id ?? "" })),
    ...canvas.jobs.map((row) => ({ kind: "job" as const, id: row.id ?? "" })),
  ].filter((record) => record.id !== "");
}

/**
 * Whether a starter canvas may be loaded over the canvas already on screen.
 *
 * It may when there is nothing to lose: no canvas at all, a simulated canvas, or
 * a canvas holding no user jobs, outcomes, or evidence. A live canvas with any
 * user-created job, outcome, or unlinked evidence is never overwritten by
 * picking a reference.
 */
export function canLoadStarterCanvas(canvas: CanvasData | null | undefined): boolean {
  if (!canvas) {
    return true;
  }
  return (
    isSimulatedCanvas(canvas) ||
    (canvas.jobs.length === 0 &&
      canvas.outcomes.length === 0 &&
      (canvas.evidence ?? []).length === 0)
  );
}

/**
 * Whether a canvas is one of the starter-reference seed boards loaded into
 * Studio state.
 */
export function isStarterCanvas(canvas: CanvasData | null | undefined): boolean {
  return (
    canvas?.provenance?.kind === "seed" &&
    canvas.provenance.reason === STARTER_CANVAS_REASON
  );
}

/**
 * Whether a canvas is a starter-reference canvas belonging to `referenceId`.
 * Checks `provenance.reference_id` first (so even a starter canvas whose
 * records were all deleted stays recognized) and falls back to the
 * `REF-<slug>-` record ID prefix for older cached snapshots.
 */
export function isStarterCanvasFor(
  canvas: CanvasData | null | undefined,
  referenceId: string | null | undefined,
): boolean {
  if (!canvas || !referenceId || !isStarterCanvas(canvas)) {
    return false;
  }
  if (canvas.provenance?.reference_id) {
    return canvas.provenance.reference_id === referenceId;
  }
  const prefix = `${referenceId}-`;
  return (
    canvas.jobs.some((row) => row.id.startsWith(prefix)) ||
    canvas.steps.some((row) => row.id?.startsWith(prefix)) ||
    canvas.outcomes.some((row) => row.id?.startsWith(prefix)) ||
    (canvas.evidence ?? []).some((row) => row.id.startsWith(prefix))
  );
}

/**
 * Overlay a starter-reference canvas when the fetched/current canvas holds no
 * user-created work. A live canvas with any user job, outcome, or evidence is
 * returned untouched. When `retainedCanvas` already holds a modified starter
 * snapshot for the same `starterReferenceId`, that snapshot is retained instead
 * of regenerating a fresh starter canvas.
 */
export function resolveStarterCanvas(
  canvas: CanvasData,
  starterReferenceId: string | null | undefined,
  retainedCanvas?: CanvasData | null,
): CanvasData {
  if (!starterReferenceId || !canLoadStarterCanvas(canvas)) {
    return canvas;
  }
  if (retainedCanvas && isStarterCanvasFor(retainedCanvas, starterReferenceId)) {
    return retainedCanvas;
  }
  return starterCanvasFor(starterReferenceId) ?? canvas;
}

function withStarterCounts(
  canvas: CanvasData,
  next: {
    jobs?: Job[];
    steps?: Step[];
    outcomes?: Outcome[];
    evidence?: Evidence[];
  },
): CanvasData {
  const jobs = next.jobs ?? canvas.jobs;
  const steps = next.steps ?? canvas.steps;
  const outcomes = next.outcomes ?? canvas.outcomes;
  const evidence = next.evidence ?? canvas.evidence ?? [];
  return {
    ...canvas,
    source: "seed",
    jobs,
    steps,
    outcomes,
    evidence,
    ...(canvas.provenance
      ? {
          provenance: {
            ...canvas.provenance,
            record_counts: {
              jobs: jobs.length,
              steps: steps.length,
              outcomes: outcomes.length,
              evidence: evidence.length,
            },
          },
        }
      : {}),
  };
}

function nextStarterRecordId(canvas: CanvasData, suffix: "JOB" | "STP" | "O"): string {
  const prefix = canvas.provenance?.reference_id ?? "REF-custom";
  const existing = new Set<string>([
    ...canvas.jobs.map((row) => row.id),
    ...canvas.steps.map((row) => row.id ?? ""),
    ...canvas.outcomes.map((row) => row.id ?? ""),
  ]);
  let index =
    suffix === "JOB"
      ? canvas.jobs.length + 1
      : suffix === "STP"
        ? canvas.steps.length + 1
        : canvas.outcomes.length + 1;
  let candidate = `${prefix}-${suffix}-${index}`;
  while (existing.has(candidate)) {
    index += 1;
    candidate = `${prefix}-${suffix}-${index}`;
  }
  return candidate;
}

/**
 * Remove one starter record from an in-memory starter canvas without hitting
 * the live store, keeping provenance counts accurate.
 */
export function removeStarterRecord(
  canvas: CanvasData,
  kind: "job" | "step" | "outcome" | "evidence",
  id: string,
): CanvasData {
  const jobs = kind === "job" ? canvas.jobs.filter((row) => row.id !== id) : canvas.jobs;
  const steps =
    kind === "step"
      ? canvas.steps.filter((row) => row.id !== id)
      : kind === "job"
        ? canvas.steps.filter((row) => row.job_id !== id)
        : canvas.steps;
  const outcomes =
    kind === "outcome"
      ? canvas.outcomes.filter((row) => row.id !== id)
      : kind === "job"
        ? canvas.outcomes.filter((row) => row.job_id !== id)
        : kind === "step"
          ? canvas.outcomes.filter((row) => row.step_id !== id)
          : canvas.outcomes;
  const existingEvidence = canvas.evidence ?? [];
  const evidence =
    kind === "evidence"
      ? existingEvidence.filter((row) => row.id !== id)
      : kind === "job"
        ? existingEvidence.filter((row) => row.job_id !== id)
        : kind === "step"
          ? existingEvidence.filter((row) => row.step_id !== id)
          : existingEvidence.filter((row) => row.outcome_id !== id);
  return withStarterCounts(canvas, { jobs, steps, outcomes, evidence });
}

/** Update a starter job in memory, preserving seed provenance. */
export function updateStarterJob(
  canvas: CanvasData,
  jobId: string,
  payload: { name?: string; description?: string },
): CanvasData | null {
  if (!canvas.jobs.some((job) => job.id === jobId)) {
    return null;
  }
  const jobs = canvas.jobs.map((job) =>
    job.id === jobId
      ? {
          ...job,
          name: payload.name === undefined ? job.name : payload.name.trim(),
          description:
            payload.description === undefined ? job.description : payload.description.trim(),
        }
      : job,
  );
  return withStarterCounts(canvas, { jobs });
}

/** Add a step under a starter job in memory, keeping steps ordered. */
export function addStarterStep(
  canvas: CanvasData,
  payload: { job_id: string; name: string; order: number },
): CanvasData | null {
  if (!canvas.jobs.some((job) => job.id === payload.job_id)) {
    return null;
  }
  const step: Step = {
    id: nextStarterRecordId(canvas, "STP"),
    job_id: payload.job_id,
    name: payload.name.trim(),
    order: payload.order,
    stage: STARTER_STEP_STAGES[payload.order - 1] ?? null,
  };
  const steps = [...canvas.steps, step].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return withStarterCounts(canvas, { steps });
}

/** Update a starter step's name or order in memory, keeping steps ordered. */
export function updateStarterStep(
  canvas: CanvasData,
  stepId: string,
  payload: { name?: string; order?: number },
): CanvasData | null {
  if (!canvas.steps.some((step) => step.id === stepId)) {
    return null;
  }
  const steps = canvas.steps
    .map((step) =>
      step.id === stepId
        ? {
            ...step,
            name: payload.name === undefined ? step.name : payload.name.trim(),
            order: payload.order === undefined ? step.order : payload.order,
          }
        : step,
    )
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  return withStarterCounts(canvas, { steps });
}

/** Add an outcome under a starter job in memory, computing its opportunity score. */
export function addStarterOutcome(
  canvas: CanvasData,
  payload: Omit<AddOutcomePayload, "mcp_url">,
): { canvas: CanvasData; outcome: Outcome } | null {
  if (!canvas.jobs.some((job) => job.id === payload.job_id)) {
    return null;
  }
  const outcome: Outcome = {
    id: nextStarterRecordId(canvas, "O"),
    job_id: payload.job_id,
    step_id: null,
    statement: payload.statement.trim(),
    importance: payload.importance,
    satisfaction: payload.satisfaction,
    opportunity_score: opportunityScore(payload.importance, payload.satisfaction),
    importance_n: payload.importance_n ?? null,
    satisfaction_n: payload.satisfaction_n ?? null,
    score_method: payload.score_method ?? "estimate",
  };
  return {
    canvas: withStarterCounts(canvas, { outcomes: [...canvas.outcomes, outcome] }),
    outcome,
  };
}

/** Update a starter outcome's statement or scores in memory. */
export function updateStarterOutcome(
  canvas: CanvasData,
  outcomeId: string,
  payload: { statement?: string; importance?: number | null; satisfaction?: number | null },
): { canvas: CanvasData; outcome: Outcome } | null {
  const existing = canvas.outcomes.find((row) => row.id === outcomeId);
  if (!existing) {
    return null;
  }
  const importance =
    payload.importance === undefined ? (existing.importance ?? null) : payload.importance;
  const satisfaction =
    payload.satisfaction === undefined ? (existing.satisfaction ?? null) : payload.satisfaction;
  const updated: Outcome = {
    ...existing,
    statement:
      payload.statement === undefined ? existing.statement : payload.statement.trim(),
    importance,
    satisfaction,
    opportunity_score:
      importance !== null && satisfaction !== null
        ? opportunityScore(importance, satisfaction)
        : null,
  };
  const outcomes = canvas.outcomes.map((row) => (row.id === outcomeId ? updated : row));
  return {
    canvas: withStarterCounts(canvas, { outcomes }),
    outcome: updated,
  };
}

/** Promote a starter evidence row into a starter job or outcome in memory. */
export function promoteStarterEvidence(
  canvas: CanvasData,
  evidenceId: string,
  payload: {
    target: "job" | "outcome";
    job_id?: string;
    statement?: string;
    name?: string;
    importance?: number;
    satisfaction?: number;
  },
): CanvasData | null {
  const evidence = (canvas.evidence ?? []).find((row) => row.id === evidenceId);
  if (!evidence) {
    return null;
  }
  if (payload.target === "job") {
    const job: Job = {
      id: nextStarterRecordId(canvas, "JOB"),
      name: payload.name?.trim() || evidence.name || "Starter job",
      description: evidence.content ?? undefined,
    };
    return withStarterCounts(canvas, { jobs: [...canvas.jobs, job] });
  }
  const targetJobId = payload.job_id ?? evidence.job_id ?? canvas.jobs[0]?.id;
  if (!targetJobId || !canvas.jobs.some((job) => job.id === targetJobId)) {
    return null;
  }
  const weighted =
    payload.importance !== undefined && payload.satisfaction !== undefined
      ? confidenceWeightedInputs(payload.importance, payload.satisfaction, evidence.confidence)
      : null;
  const outcome: Outcome = {
    id: nextStarterRecordId(canvas, "O"),
    job_id: targetJobId,
    step_id: evidence.step_id ?? null,
    statement: payload.statement?.trim() || evidence.content || evidence.name || "Starter outcome",
    importance: weighted?.importance ?? null,
    satisfaction: weighted?.satisfaction ?? null,
    opportunity_score: weighted ? opportunityScore(weighted.importance, weighted.satisfaction) : null,
    score_method: "estimate",
  };
  return withStarterCounts(canvas, { outcomes: [...canvas.outcomes, outcome] });
}

/** Every reference this build can build a starter canvas for. */
export function starterCanvases(): Array<{ reference: StarterReference; canvas: CanvasData }> {
  return STARTER_REFERENCES.flatMap((reference) => {
    const canvas = starterCanvasFor(reference.id);
    return canvas ? [{ reference, canvas }] : [];
  });
}
