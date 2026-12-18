import type { CanvasData, Evidence, Job, Outcome, ScoreSnapshot, Step } from "../../types";
import { confidenceWeightedInputs, opportunityScore } from "../../lib/odi";
import { LocalAnonymousSession, type AuthSession } from "../auth/session";
import { notFound, validation } from "../errors";
import { newId, nowIso } from "../id";
import type {
  LocalStore,
  OwnedRecord,
  StoredEvidence,
  StoredJob,
  StoredOutcome,
  StoredStep,
} from "../store/types";

function stripJob(job: StoredJob): Job {
  return { id: job.id, name: job.name, description: job.description };
}

function stripStep(step: StoredStep): Step {
  return {
    id: step.id,
    job_id: step.job_id,
    name: step.name,
    order: step.order,
  };
}

function stripOutcome(outcome: StoredOutcome): Outcome {
  return {
    id: outcome.id,
    job_id: outcome.job_id,
    statement: outcome.statement,
    importance: outcome.importance,
    satisfaction: outcome.satisfaction,
    opportunity_score: outcome.opportunity_score,
  };
}

function stripEvidence(record: StoredEvidence): Evidence {
  return {
    id: record.id,
    source_name: record.source_name,
    source_kind: record.source_kind,
    item_type: record.item_type,
    name: record.name,
    content: record.content,
    url: record.url ?? null,
    job_id: record.job_id ?? null,
    step_id: record.step_id ?? null,
    outcome_id: record.outcome_id ?? null,
    confidence: record.confidence ?? "claimed",
  };
}

const WRAPPING_QUOTES = "\"'“”‘’«»";

/** The first non-blank line, or `""` — mirrors `_first_line` in core services. */
function firstLine(text: string | undefined): string {
  for (const line of (text ?? "").split("\n")) {
    const stripped = line.trim();
    if (stripped) {
      return stripped;
    }
  }
  return "";
}

/** One quote, however it was rendered — mirrors `normalize_quote_text` in core:
 * NFC, collapsed whitespace, casefolded, wrapping quotes removed, terminal
 * punctuation stripped. Name and raw payload are excluded on purpose, so a
 * connector that relabels the same sentence cannot make a second customer. */
function normalizedQuote(record: StoredEvidence): string {
  let text = (record.content ?? "").normalize("NFC");
  text = text
    .split(/\s+/)
    .filter((part) => part.length > 0)
    .join(" ")
    .toLowerCase();
  while (text && WRAPPING_QUOTES.includes(text[0])) {
    text = text.slice(1).trimStart();
  }
  while (text && WRAPPING_QUOTES.includes(text[text.length - 1])) {
    text = text.slice(0, -1).trimEnd();
  }
  return text.replace(/[.!?,;:]+$/, "");
}

function sameQuote(a: StoredEvidence, b: StoredEvidence): boolean {
  return (
    (a.source_kind ?? "") === (b.source_kind ?? "") &&
    (a.source_name ?? "") === (b.source_name ?? "") &&
    normalizedQuote(a) === normalizedQuote(b)
  );
}

function validateName(value: string, label: string): string {
  const cleaned = value.trim();
  if (!cleaned) {
    throw validation(`${label} cannot be empty.`);
  }
  return cleaned;
}

function validateScore(value: number | null | undefined, label: string): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (!Number.isFinite(value) || value < 1 || value > 10) {
    throw validation(`${label} must be between 1 and 10.`);
  }
  return value;
}

function validateOrder(value: number): number {
  if (!Number.isInteger(value) || value < 0) {
    throw validation("Step order must be a whole number of zero or more.");
  }
  return value;
}

export class LocalDataService {
  constructor(
    private readonly store: LocalStore,
    private readonly session: AuthSession = new LocalAnonymousSession(),
  ) {}

  /** The owner every created record carries (#1294). */
  private async owned(): Promise<OwnedRecord> {
    const [workspace_id, actor] = await Promise.all([
      this.session.workspaceId(),
      this.session.actor(),
    ]);
    return { workspace_id, created_by: actor.id, updated_by: actor.id };
  }

  /** Only `updated_by` moves on an edit; the creator and workspace are fixed. */
  private async editor(): Promise<{ updated_by: string }> {
    const actor = await this.session.actor();
    return { updated_by: actor.id };
  }

  async fetchCanvas(): Promise<CanvasData> {
    const [jobs, steps, outcomes, evidence] = await Promise.all([
      this.store.listJobs(),
      this.store.listSteps(),
      this.store.listOutcomes(),
      this.store.listEvidence(),
    ]);
    const empty = jobs.length === 0 && steps.length === 0 && outcomes.length === 0;
    return {
      jobs: jobs.map(stripJob),
      steps: steps.map(stripStep),
      outcomes: outcomes.map(stripOutcome),
      evidence: evidence.map(stripEvidence),
      source: "browser",
      provenance: {
        kind: empty ? "empty" : "live",
        reason: empty ? "local_store_empty" : "local_store",
        generated_at: new Date().toISOString(),
        record_counts: {
          jobs: jobs.length,
          steps: steps.length,
          outcomes: outcomes.length,
          evidence: evidence.length,
        },
      },
    };
  }

  async createJob(input: { name: string; description?: string }): Promise<Job> {
    const now = nowIso();
    const job: StoredJob = {
      ...(await this.owned()),
      id: newId(),
      name: validateName(input.name, "Job name"),
      description: (input.description ?? "").trim(),
      seq: await this.store.nextSeq(),
      created_at: now,
      updated_at: now,
    };
    await this.store.putJob(job);
    return stripJob(job);
  }

  async updateJob(
    jobId: string,
    input: { name?: string; description?: string },
  ): Promise<Job> {
    const existing = await this.store.getJob(jobId);
    if (!existing) {
      throw notFound("Job", jobId);
    }
    const next: StoredJob = {
      ...existing,
      ...(await this.editor()),
      name: input.name === undefined ? existing.name : validateName(input.name, "Job name"),
      description:
        input.description === undefined ? existing.description : input.description.trim(),
      updated_at: nowIso(),
    };
    await this.store.putJob(next);
    return stripJob(next);
  }

  async deleteJob(jobId: string): Promise<{ deleted: string }> {
    if (!(await this.store.getJob(jobId))) {
      throw notFound("Job", jobId);
    }
    const steps = await this.store.listSteps(jobId);
    for (const step of steps) {
      await this.deleteStepCascade(step.id);
    }
    const outcomes = await this.store.listOutcomes(jobId);
    for (const outcome of outcomes) {
      await this.store.deleteOutcome(outcome.id);
    }
    await this.store.deleteJob(jobId);
    return { deleted: jobId };
  }

  async addStep(input: { job_id: string; name: string; order: number }): Promise<Step> {
    if (!(await this.store.getJob(input.job_id))) {
      throw notFound("Job", input.job_id);
    }
    const now = nowIso();
    const step: StoredStep = {
      ...(await this.owned()),
      id: newId(),
      job_id: input.job_id,
      name: validateName(input.name, "Step name"),
      order: validateOrder(input.order),
      seq: await this.store.nextSeq(),
      created_at: now,
      updated_at: now,
    };
    await this.store.putStep(step);
    return stripStep(step);
  }

  async updateStep(
    stepId: string,
    input: { name?: string; order?: number },
  ): Promise<Step> {
    const existing = await this.store.getStep(stepId);
    if (!existing) {
      throw notFound("Step", stepId);
    }
    const next: StoredStep = {
      ...existing,
      ...(await this.editor()),
      name: input.name === undefined ? existing.name : validateName(input.name, "Step name"),
      order: input.order === undefined ? existing.order : validateOrder(input.order),
      updated_at: nowIso(),
    };
    await this.store.putStep(next);
    return stripStep(next);
  }

  async deleteStep(stepId: string): Promise<{ deleted: string }> {
    if (!(await this.store.getStep(stepId))) {
      throw notFound("Step", stepId);
    }
    await this.deleteStepCascade(stepId);
    return { deleted: stepId };
  }

  private async deleteStepCascade(stepId: string): Promise<void> {
    const outcomes = await this.store.listOutcomes();
    for (const outcome of outcomes) {
      if (outcome.step_id === stepId) {
        await this.store.deleteOutcome(outcome.id);
      }
    }
    await this.store.deleteStep(stepId);
  }

  async addOutcome(input: {
    job_id: string;
    statement: string;
    importance: number | null;
    satisfaction: number | null;
    step_id?: string | null;
  }): Promise<Outcome> {
    if (!(await this.store.getJob(input.job_id))) {
      throw notFound("Job", input.job_id);
    }
    if (input.step_id && !(await this.store.getStep(input.step_id))) {
      throw notFound("Step", input.step_id);
    }
    const importance = validateScore(input.importance, "Importance");
    const satisfaction = validateScore(input.satisfaction, "Satisfaction");
    const now = nowIso();
    const outcome: StoredOutcome = {
      ...(await this.owned()),
      id: newId(),
      job_id: input.job_id,
      step_id: input.step_id ?? null,
      statement: validateName(input.statement, "Outcome statement"),
      importance,
      satisfaction,
      opportunity_score:
        importance !== null && satisfaction !== null
          ? opportunityScore(importance, satisfaction)
          : null,
      seq: await this.store.nextSeq(),
      created_at: now,
      updated_at: now,
    };
    await this.store.putOutcome(outcome);
    await this.recordScoreSnapshot(outcome, null);
    return stripOutcome(outcome);
  }

  async updateOutcome(
    outcomeId: string,
    input: {
      statement?: string;
      importance?: number | null;
      satisfaction?: number | null;
      note?: string | null;
      importance_n?: number | null;
      satisfaction_n?: number | null;
      score_method?: "estimate" | "survey" | "import";
    },
  ): Promise<Outcome> {
    const existing = await this.store.getOutcome(outcomeId);
    if (!existing) {
      throw notFound("Outcome", outcomeId);
    }
    const importance =
      input.importance === undefined
        ? existing.importance
        : validateScore(input.importance, "Importance");
    const satisfaction =
      input.satisfaction === undefined
        ? existing.satisfaction
        : validateScore(input.satisfaction, "Satisfaction");
    const next: StoredOutcome = {
      ...existing,
      ...(await this.editor()),
      statement:
        input.statement === undefined
          ? existing.statement
          : validateName(input.statement, "Outcome statement"),
      importance,
      satisfaction,
      opportunity_score:
        importance !== null && satisfaction !== null
          ? opportunityScore(importance, satisfaction)
          : null,
      updated_at: nowIso(),
    };
    await this.store.putOutcome(next);
    // A score change is the event a history records; a statement-only edit is not
    // a score state and writes no snapshot (#1288).
    const scoreChanged =
      importance !== existing.importance || satisfaction !== existing.satisfaction;
    if (scoreChanged) {
      await this.recordScoreSnapshot(next, input.note ?? null, {
        importance_n: input.importance_n,
        satisfaction_n: input.satisfaction_n,
        score_method: input.score_method,
      });
    }
    return stripOutcome(next);
  }

  async deleteOutcome(outcomeId: string): Promise<{ deleted: string }> {
    if (!(await this.store.getOutcome(outcomeId))) {
      throw notFound("Outcome", outcomeId);
    }
    await this.store.deleteScoreSnapshots(outcomeId);
    await this.store.deleteOutcome(outcomeId);
    return { deleted: outcomeId };
  }

  /** An outcome's accepted score snapshots, oldest first (#1288). */
  async listScoreHistory(outcomeId: string): Promise<ScoreSnapshot[]> {
    return this.store.listScoreSnapshots(outcomeId);
  }

  private async recordScoreSnapshot(
    outcome: StoredOutcome,
    note: string | null,
    sample?: {
      importance_n?: number | null;
      satisfaction_n?: number | null;
      score_method?: "estimate" | "survey" | "import";
    },
  ): Promise<void> {
    const snapshot: ScoreSnapshot = {
      id: newId(),
      outcome_id: outcome.id,
      at: outcome.updated_at,
      importance: outcome.importance,
      satisfaction: outcome.satisfaction,
      opportunity_score: outcome.opportunity_score,
      importance_n: sample?.importance_n ?? null,
      satisfaction_n: sample?.satisfaction_n ?? null,
      score_method: sample?.score_method ?? "estimate",
      note,
    };
    await this.store.putScoreSnapshot(snapshot);
  }

  async addEvidence(input: {
    source_name?: string;
    source_kind?: string;
    item_type?: string;
    name: string;
    content: string;
    url?: string;
    job_id?: string;
    step_id?: string;
    outcome_id?: string;
    confidence?: "verified" | "claimed";
  }): Promise<Evidence> {
    if (input.job_id && !(await this.store.getJob(input.job_id))) {
      throw notFound("Job", input.job_id);
    }
    const now = nowIso();
    const record: StoredEvidence = {
      ...(await this.owned()),
      id: newId(),
      source_name: input.source_name,
      source_kind: input.source_kind,
      item_type: input.item_type,
      name: validateName(input.name, "Evidence name"),
      content: input.content,
      url: input.url ?? null,
      job_id: input.job_id ?? null,
      step_id: input.step_id ?? null,
      outcome_id: input.outcome_id ?? null,
      confidence: input.confidence ?? "claimed",
      seq: await this.store.nextSeq(),
      created_at: now,
      updated_at: now,
    };
    await this.store.putEvidence(record);
    return stripEvidence(record);
  }

  async deleteEvidence(evidenceId: string): Promise<{ deleted: string }> {
    if (!(await this.store.getEvidence(evidenceId))) {
      throw notFound("Evidence", evidenceId);
    }
    await this.store.deleteEvidence(evidenceId);
    return { deleted: evidenceId };
  }

  /**
   * Turn a customer quote into a Job or a scored Outcome, as
   * `ODIService.promote_evidence` does (`packages/core/src/agentic_odi_core/services.py`).
   * The inputs are confidence-weighted before scoring; a quote promotes at most
   * once unless `force` asks for a second opportunity.
   */
  async promoteEvidence(
    evidenceId: string,
    payload: {
      target: "job" | "outcome";
      job_id?: string;
      statement?: string;
      name?: string;
      importance?: number;
      satisfaction?: number;
      force?: boolean;
    },
  ): Promise<{ ok: boolean; result: Job | Outcome }> {
    const evidence = await this.store.getEvidence(evidenceId);
    if (!evidence) {
      throw notFound("Evidence", evidenceId);
    }

    if (payload.target === "job") {
      const label =
        (payload.name || evidence.name || "").trim() ||
        firstLine(evidence.content) ||
        "Imported job";
      const job = await this.createJob({
        name: label,
        description: evidence.content || undefined,
      });
      return { ok: true, result: job };
    }

    if (payload.target === "outcome") {
      const existing = await this.promotedOutcomeFor(evidence);
      if (existing && !payload.force) {
        if (evidence.outcome_id !== existing.id) {
          await this.store.putEvidence({
            ...evidence,
            outcome_id: existing.id,
            updated_at: nowIso(),
          });
        }
        return { ok: true, result: existing };
      }
      const jobId = payload.job_id || evidence.job_id;
      if (!jobId) {
        throw validation("job_id is required to promote evidence to an outcome");
      }
      const statement =
        payload.statement ||
        (evidence.name || "").trim() ||
        firstLine(evidence.content) ||
        "Untitled outcome";
      if (payload.importance === undefined || payload.satisfaction === undefined) {
        throw validation(
          "Promoting evidence to an outcome requires both importance and satisfaction scores.",
        );
      }
      const weighted = confidenceWeightedInputs(
        payload.importance,
        payload.satisfaction,
        evidence.confidence,
      );
      const outcome = await this.addOutcome({
        job_id: jobId,
        statement,
        importance: weighted.importance,
        satisfaction: weighted.satisfaction,
        step_id: evidence.step_id ?? null,
      });
      await this.store.putEvidence({
        ...evidence,
        outcome_id: outcome.id,
        updated_at: nowIso(),
      });
      return { ok: true, result: outcome };
    }

    throw validation(`Unknown promotion target: ${payload.target as string}`);
  }

  /** The outcome this quote already supports, if any — core's
   * `promoted_outcome_for`, keyed by source plus normalized content. */
  private async promotedOutcomeFor(evidence: StoredEvidence): Promise<Outcome | null> {
    if (evidence.outcome_id) {
      const linked = await this.store.getOutcome(evidence.outcome_id);
      if (linked) {
        return stripOutcome(linked);
      }
    }
    for (const candidate of await this.store.listEvidence()) {
      if (!candidate.outcome_id || !sameQuote(candidate, evidence)) {
        continue;
      }
      const linked = await this.store.getOutcome(candidate.outcome_id);
      if (linked) {
        return stripOutcome(linked);
      }
    }
    return null;
  }

  async computeOpportunity(importance: number, satisfaction: number): Promise<number> {
    return opportunityScore(
      validateScore(importance, "Importance") ?? importance,
      validateScore(satisfaction, "Satisfaction") ?? satisfaction,
    );
  }
}
