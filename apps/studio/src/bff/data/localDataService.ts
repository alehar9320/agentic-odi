import type { CanvasData, Evidence, Job, Outcome, ScoreSnapshot, Segment, Step, Strategy } from "../../types";
import { toJobStatement } from "../../lib/jobStatement";
import {
  countQueuedCaptures as countCaptures,
  failCapture,
  listFailedCaptures as listFailed,
  listQueuedCaptures as listCaptures,
  outcomeFromCapture,
  queueCapture as enqueueCapture,
} from "../capture";
import { confidenceWeightedInputs, opportunityScore } from "../../lib/odi";
import { clusterStrategy } from "../../domain/segmentation";
import { proposeStrategy as proposeDomainStrategy } from "../../domain/strategy";
import { LocalAnonymousSession, type AuthSession } from "../auth/session";
import { notFound, validation } from "../errors";
import { newId, nowIso } from "../id";
import type {
  LocalStore,
  OwnedRecord,
  OutboxRecord,
  StoreWriteTx,
  StoredEvidence,
  StoredJob,
  StoredOutcome,
  StoredStep,
} from "../store/types";
import {
  LocalSignalService,
  evidenceIngestedTitle,
  jobAddedTitle,
  opportunityCrossedTitle,
  opportunityCrossing,
  outcomeScoredTitle,
} from "./localSignalService";

export type PromotionChange =
  | { target: "job"; job: Job }
  | {
      target: "outcome";
      outcome: Outcome;
      step_id: string | null;
      created: boolean;
      evidence_id: string;
      evidence_linked: boolean;
    };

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
    // Kept in the canvas: sample cleanup needs it to see a foreign outcome
    // that hangs off the sample step before it deletes that step.
    step_id: outcome.step_id ?? null,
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

/**
 * Unicode full-casefold replacements beyond JS `toLowerCase()`, mirroring
 * Python's `str.casefold()` (`Straße` -> `strasse`, `STRAẞE` -> `strasse`,
 * `ﬁ` -> `fi`, `ς` -> `σ`, etc.).
 */
const CASEFOLD_EXCEPTIONS: Record<string, string> = {
  "\u00b5": "\u03bc",
  "\u00df": "ss",
  "\u0149": "\u02bcn",
  "\u017f": "s",
  "\u01f0": "j\u030c",
  "\u0345": "\u03b9",
  "\u0390": "\u03b9\u0308\u0301",
  "\u03b0": "\u03c5\u0308\u0301",
  "\u03c2": "\u03c3",
  "\u03d0": "\u03b2",
  "\u03d1": "\u03b8",
  "\u03d5": "\u03c6",
  "\u03d6": "\u03c0",
  "\u03f0": "\u03ba",
  "\u03f1": "\u03c1",
  "\u03f5": "\u03b5",
  "\u0587": "\u0565\u0582",
  "\u1c80": "\u0432",
  "\u1c81": "\u0434",
  "\u1c82": "\u043e",
  "\u1c83": "\u0441",
  "\u1c84": "\u0442",
  "\u1c85": "\u0442",
  "\u1c86": "\u044a",
  "\u1c87": "\u0463",
  "\u1c88": "\ua64b",
  "\u1c8a": "\u1c89",
  "\u1e96": "h\u0331",
  "\u1e97": "t\u0308",
  "\u1e98": "w\u030a",
  "\u1e99": "y\u030a",
  "\u1e9a": "a\u02be",
  "\u1e9b": "\u1e61",
  "\u1f50": "\u03c5\u0313",
  "\u1f52": "\u03c5\u0313\u0300",
  "\u1f54": "\u03c5\u0313\u0301",
  "\u1f56": "\u03c5\u0313\u0342",
  "\u1f80": "\u1f00\u03b9",
  "\u1f81": "\u1f01\u03b9",
  "\u1f82": "\u1f02\u03b9",
  "\u1f83": "\u1f03\u03b9",
  "\u1f84": "\u1f04\u03b9",
  "\u1f85": "\u1f05\u03b9",
  "\u1f86": "\u1f06\u03b9",
  "\u1f87": "\u1f07\u03b9",
  "\u1f90": "\u1f20\u03b9",
  "\u1f91": "\u1f21\u03b9",
  "\u1f92": "\u1f22\u03b9",
  "\u1f93": "\u1f23\u03b9",
  "\u1f94": "\u1f24\u03b9",
  "\u1f95": "\u1f25\u03b9",
  "\u1f96": "\u1f26\u03b9",
  "\u1f97": "\u1f27\u03b9",
  "\u1fa0": "\u1f60\u03b9",
  "\u1fa1": "\u1f61\u03b9",
  "\u1fa2": "\u1f62\u03b9",
  "\u1fa3": "\u1f63\u03b9",
  "\u1fa4": "\u1f64\u03b9",
  "\u1fa5": "\u1f65\u03b9",
  "\u1fa6": "\u1f66\u03b9",
  "\u1fa7": "\u1f67\u03b9",
  "\u1fb2": "\u1f70\u03b9",
  "\u1fb3": "\u03b1\u03b9",
  "\u1fb4": "\u03ac\u03b9",
  "\u1fb6": "\u03b1\u0342",
  "\u1fb7": "\u03b1\u0342\u03b9",
  "\u1fbe": "\u03b9",
  "\u1fc2": "\u1f74\u03b9",
  "\u1fc3": "\u03b7\u03b9",
  "\u1fc4": "\u03ae\u03b9",
  "\u1fc6": "\u03b7\u0342",
  "\u1fc7": "\u03b7\u0342\u03b9",
  "\u1fd2": "\u03b9\u0308\u0300",
  "\u1fd3": "\u03b9\u0308\u0301",
  "\u1fd6": "\u03b9\u0342",
  "\u1fd7": "\u03b9\u0308\u0342",
  "\u1fe2": "\u03c5\u0308\u0300",
  "\u1fe3": "\u03c5\u0308\u0301",
  "\u1fe4": "\u03c1\u0313",
  "\u1fe6": "\u03c5\u0342",
  "\u1fe7": "\u03c5\u0308\u0342",
  "\u1ff2": "\u1f7c\u03b9",
  "\u1ff3": "\u03c9\u03b9",
  "\u1ff4": "\u03ce\u03b9",
  "\u1ff6": "\u03c9\u0342",
  "\u1ff7": "\u03c9\u0342\u03b9",
  "\ufb00": "ff",
  "\ufb01": "fi",
  "\ufb02": "fl",
  "\ufb03": "ffi",
  "\ufb04": "ffl",
  "\ufb05": "st",
  "\ufb06": "st",
  "\ufb13": "\u0574\u0576",
  "\ufb14": "\u0574\u0565",
  "\ufb15": "\u0574\u056b",
  "\ufb16": "\u057e\u0576",
  "\ufb17": "\u0574\u056d",
};

function casefold(text: string): string {
  const lowered = text.toLowerCase();
  let out = "";
  for (const ch of lowered) {
    out += Object.hasOwn(CASEFOLD_EXCEPTIONS, ch) ? CASEFOLD_EXCEPTIONS[ch] : ch;
  }
  return out;
}

const LINE_SEPARATORS = new Set([
  "\n",
  "\r",
  "\v",
  "\f",
  String.fromCharCode(0x1c),
  String.fromCharCode(0x1d),
  String.fromCharCode(0x1e),
  "\u0085",
  "\u2028",
  "\u2029",
]);

/** The first non-blank line, or `""` — mirrors `_first_line` in core services. */
function firstLine(text: string | undefined): string {
  const raw = text ?? "";
  let start = 0;
  for (let i = 0; i < raw.length; i += 1) {
    if (LINE_SEPARATORS.has(raw[i])) {
      const stripped = raw.slice(start, i).trim();
      if (stripped) {
        return stripped;
      }
      if (raw[i] === "\r" && raw[i + 1] === "\n") {
        i += 1;
      }
      start = i + 1;
    }
  }
  return raw.slice(start).trim();
}

/** One quote, however it was rendered — mirrors `normalize_quote_text` in core:
 * NFC, collapsed whitespace, casefolded, wrapping quotes removed, terminal
 * punctuation stripped. Name and raw payload are excluded on purpose, so a
 * connector that relabels the same sentence cannot make a second customer. */
function normalizedQuote(record: StoredEvidence): string {
  let text = casefold(
    (record.content ?? "")
      .normalize("NFC")
      .split(/\s+/)
      .filter((part) => part.length > 0)
      .join(" "),
  );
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
  private readonly signals: LocalSignalService;

  constructor(
    private readonly store: LocalStore,
    private readonly session: AuthSession = new LocalAnonymousSession(),
  ) {
    this.signals = new LocalSignalService(store);
  }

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

  /**
   * Signals are a derived inbox, never the primary write: once the job,
   * outcome, score snapshot, or evidence row has committed, a signal storage
   * failure must not report the write as failed or block later history writes.
   */
  private async recordSignalSafely(run: () => Promise<unknown>): Promise<void> {
    try {
      await run();
    } catch (error) {
      console.warn("Local signal recording failed after write committed:", error);
    }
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
      // Conversational input is massaged into the Job-to-be-Done format, the
      // same rule the Python service applies; clean names pass through.
      name: validateName(toJobStatement(input.name), "Job name"),
      description: (input.description ?? "").trim(),
      seq: await this.store.nextSeq(),
      created_at: now,
      updated_at: now,
    };
    await this.store.putJob(job);
    await this.recordSignalSafely(() =>
      this.signals.record({
        kind: "job_added",
        title: jobAddedTitle(job.name),
        subjectKind: "job",
        subjectId: job.id,
        discriminator: job.id,
      }),
    );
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
      name:
        input.name === undefined
          ? existing.name
          : validateName(toJobStatement(input.name), "Job name"),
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
      await this.deleteOutcome(outcome.id);
    }
    await this.store.deleteAlternativesForJob(jobId);
    await this.store.deleteJob(jobId);
    // Research evidence survives a job delete; it is unlinked, never destroyed.
    await this.unlinkEvidence((item) => item.job_id === jobId, { job_id: null });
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
        await this.deleteOutcome(outcome.id);
      }
    }
    await this.store.deleteStep(stepId);
    await this.unlinkEvidence((item) => item.step_id === stepId, { step_id: null });
  }

  /** Point evidence at `null` instead of deleting it, matching `ODIService`. */
  private async unlinkEvidence(
    matches: (item: StoredEvidence) => boolean,
    updates: Pick<StoredEvidence, "job_id" | "step_id" | "outcome_id">,
  ): Promise<void> {
    await this.store.writeTransaction(async (tx) => {
      for (const item of await tx.listEvidence()) {
        if (matches(item)) {
          await tx.putEvidence({ ...item, ...updates, updated_at: nowIso() });
        }
      }
    });
  }

  /**
   * Mirror a sidecar-owned job into the local store when it is not already
   * present, without enqueueing a job creation in the outbox. This lets offline
   * outcome captures for a displayed sidecar job persist locally and survive a
   * reload until the sidecar returns.
   */
  async ensureMirroredJob(job: Job): Promise<void> {
    if (!job.id || (await this.store.getJob(job.id))) {
      return;
    }
    const now = nowIso();
    const stored: StoredJob = {
      ...(await this.owned()),
      id: job.id,
      name: job.name ?? job.id,
      description: job.description ?? "",
      seq: await this.store.nextSeq(),
      created_at: now,
      updated_at: now,
    };
    await this.store.putJob(stored);
  }

  async addOutcome(input: {
    job_id: string;
    statement: string;
    importance: number | null;
    satisfaction: number | null;
    step_id?: string | null;
    jobSnapshot?: Job;
  }): Promise<Outcome> {
    if (!(await this.store.getJob(input.job_id))) {
      if (input.jobSnapshot && input.jobSnapshot.id === input.job_id) {
        await this.ensureMirroredJob(input.jobSnapshot);
      } else {
        throw notFound("Job", input.job_id);
      }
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
    const editor = await this.editor();
    const { existing, next, scoreChanged, changeId } = await this.store.writeTransaction(
      async (tx) => {
        const current = await tx.getOutcome(outcomeId);
        if (!current) {
          throw notFound("Outcome", outcomeId);
        }
        const importance =
          input.importance === undefined
            ? current.importance
            : validateScore(input.importance, "Importance");
        const satisfaction =
          input.satisfaction === undefined
            ? current.satisfaction
            : validateScore(input.satisfaction, "Satisfaction");
        const updated: StoredOutcome = {
          ...current,
          ...editor,
          statement:
            input.statement === undefined
              ? current.statement
              : validateName(input.statement, "Outcome statement"),
          importance,
          satisfaction,
          opportunity_score:
            importance !== null && satisfaction !== null
              ? opportunityScore(importance, satisfaction)
              : null,
          updated_at: nowIso(),
        };
        await tx.putOutcome(updated);
        // A score change is the event a history records; a statement-only edit is not
        // a score state and writes no snapshot (#1288).
        const changed =
          importance !== current.importance || satisfaction !== current.satisfaction;
        const id = changed ? newId() : null;
        if (changed && id) {
          const snapshot: ScoreSnapshot = {
            id,
            outcome_id: updated.id,
            at: updated.updated_at,
            importance: updated.importance,
            satisfaction: updated.satisfaction,
            opportunity_score: updated.opportunity_score,
            importance_n: input.importance_n ?? null,
            satisfaction_n: input.satisfaction_n ?? null,
            score_method: input.score_method ?? "estimate",
            note: input.note ?? null,
          };
          await tx.putScoreSnapshot(snapshot);
        }
        return { existing: current, next: updated, scoreChanged: changed, changeId: id };
      },
    );
    if (scoreChanged && changeId) {
      await this.recordSignalSafely(() => this.recordScoreSignal(existing, next, changeId));
    }
    return stripOutcome(next);
  }

  async deleteOutcome(outcomeId: string): Promise<{ deleted: string }> {
    if (!(await this.store.getOutcome(outcomeId))) {
      throw notFound("Outcome", outcomeId);
    }
    await this.store.deleteScoreSnapshots(outcomeId);
    await this.store.deleteAlternativeLinksForOutcome(outcomeId);
    await this.store.deleteOutcome(outcomeId);
    await this.unlinkEvidence((item) => item.outcome_id === outcomeId, { outcome_id: null });
    return { deleted: outcomeId };
  }

  /** An outcome's accepted score snapshots, oldest first (#1288). */
  async listScoreHistory(outcomeId: string): Promise<ScoreSnapshot[]> {
    return this.store.listScoreSnapshots(outcomeId);
  }

  /**
   * The two facts a score change produces, at the same moments the sidecar
   * records them (`_emit_outcome_updates`): a re-score, and a crossing of the
   * underserved line.
   */
  private async recordScoreSignal(
    before: StoredOutcome,
    after: StoredOutcome,
    sourceEventId: string,
  ): Promise<void> {
    await this.signals.record({
      kind: "outcome_scored",
      title: outcomeScoredTitle(after.statement),
      subjectKind: "outcome",
      subjectId: after.id,
      detail:
        `importance ${before.importance} -> ${after.importance}, ` +
        `satisfaction ${before.satisfaction} -> ${after.satisfaction}`,
      discriminator: `importance=${after.importance},satisfaction=${after.satisfaction}`,
      sourceEventId,
    });
    const crossing = opportunityCrossing(before.opportunity_score, after.opportunity_score);
    if (crossing) {
      await this.signals.record({
        kind: "opportunity_crossed",
        title: opportunityCrossedTitle(
          before.opportunity_score,
          after.opportunity_score,
          crossing.direction,
          after.statement,
        ),
        subjectKind: "outcome",
        subjectId: after.id,
        severity: crossing.severity,
        detail: `${before.opportunity_score} -> ${after.opportunity_score}`,
        discriminator: `${crossing.direction}:${after.opportunity_score}`,
        sourceEventId,
      });
    }
  }

  private async recordScoreSnapshot(
    outcome: StoredOutcome,
    note: string | null,
    sample?: {
      importance_n?: number | null;
      satisfaction_n?: number | null;
      score_method?: "estimate" | "survey" | "import";
    },
    id: string = newId(),
  ): Promise<void> {
    const snapshot: ScoreSnapshot = {
      id,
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
    await this.recordSignalSafely(() =>
      this.signals.record({
        kind: "evidence_ingested",
        title: evidenceIngestedTitle(record.source_name, record.name),
        subjectKind: "evidence",
        subjectId: record.id,
        discriminator: record.id,
      }),
    );
    return stripEvidence(record);
  }

  async deleteEvidence(evidenceId: string): Promise<{ deleted: string }> {
    if (!(await this.store.getEvidence(evidenceId))) {
      throw notFound("Evidence", evidenceId);
    }
    await this.store.deleteEvidence(evidenceId);
    return { deleted: evidenceId };
  }

  /** The evidence rows linked to one outcome, in capture order. */
  async listOutcomeEvidence(outcomeId: string): Promise<Evidence[]> {
    const records = await this.store.listEvidence();
    return records
      .filter((record) => record.outcome_id === outcomeId)
      .map(stripEvidence);
  }

  /**
   * Turn a customer quote into a Job or a scored Outcome, as
   * `ODIService.promote_evidence` does (`packages/core/src/agentic_odi_core/services.py`).
   * The inputs are confidence-weighted before scoring; a quote promotes at most
   * once unless `force` asks for a second opportunity. All reads and writes run
   * inside one atomic store transaction so concurrent tabs serialize and any
   * failure rolls back every write.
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
    onCommit?: (tx: StoreWriteTx, change: PromotionChange) => Promise<void>,
  ): Promise<{ ok: boolean; result: Job | Outcome }> {
    const owned = await this.owned();
    const promoted = await this.store.writeTransaction(async (tx) => {
      const evidence = await tx.getEvidence(evidenceId);
      if (!evidence) {
        throw notFound("Evidence", evidenceId);
      }

      if (payload.target === "job") {
        const label =
          (payload.name || evidence.name || "").trim() ||
          firstLine(evidence.content) ||
          "Imported job";
        const now = nowIso();
        const jobRecord: StoredJob = {
          ...owned,
          id: newId(),
          name: validateName(toJobStatement(label), "Job name"),
          description: (evidence.content ?? "").trim(),
          seq: await tx.nextSeq(),
          created_at: now,
          updated_at: now,
        };
        await tx.putJob(jobRecord);
        const job = stripJob(jobRecord);
        await onCommit?.(tx, { target: "job", job });
        return { ok: true, result: job } as const;
      }

      if (payload.target === "outcome") {
        const existing = await this.promotedOutcomeFor(tx, evidence);
        if (existing && !payload.force) {
          let evidenceLinked = false;
          if (evidence.outcome_id !== existing.id) {
            await tx.putEvidence({
              ...evidence,
              outcome_id: existing.id,
              updated_at: nowIso(),
            });
            evidenceLinked = true;
          }
          await onCommit?.(tx, {
            target: "outcome",
            outcome: existing,
            step_id: null,
            created: false,
            evidence_id: evidence.id,
            evidence_linked: evidenceLinked,
          });
          return { ok: true, result: existing } as const;
        }
        const jobId = payload.job_id || evidence.job_id;
        if (!jobId) {
          throw validation("job_id is required to promote evidence to an outcome");
        }
        if (!(await tx.getJob(jobId))) {
          throw notFound("Job", jobId);
        }
        if (evidence.step_id && !(await tx.getStep(evidence.step_id))) {
          throw notFound("Step", evidence.step_id);
        }
        const statement = validateName(
          payload.statement ||
            (evidence.name || "").trim() ||
            firstLine(evidence.content) ||
            "Untitled outcome",
          "Outcome statement",
        );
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
        const importance = validateScore(weighted.importance, "Importance");
        const satisfaction = validateScore(weighted.satisfaction, "Satisfaction");
        const now = nowIso();
        const outcomeRecord: StoredOutcome = {
          ...owned,
          id: newId(),
          job_id: jobId,
          step_id: evidence.step_id ?? null,
          statement,
          importance,
          satisfaction,
          opportunity_score:
            importance !== null && satisfaction !== null
              ? opportunityScore(importance, satisfaction)
              : null,
          seq: await tx.nextSeq(),
          created_at: now,
          updated_at: now,
        };
        await tx.putOutcome(outcomeRecord);
        const snapshot: ScoreSnapshot = {
          id: newId(),
          outcome_id: outcomeRecord.id,
          at: outcomeRecord.updated_at,
          importance: outcomeRecord.importance,
          satisfaction: outcomeRecord.satisfaction,
          opportunity_score: outcomeRecord.opportunity_score,
          importance_n: null,
          satisfaction_n: null,
          score_method: "estimate",
          note: null,
        };
        await tx.putScoreSnapshot(snapshot);
        await tx.putEvidence({
          ...evidence,
          outcome_id: outcomeRecord.id,
          updated_at: now,
        });
        const outcome = stripOutcome(outcomeRecord);
        await onCommit?.(tx, {
          target: "outcome",
          outcome,
          step_id: outcomeRecord.step_id,
          created: true,
          evidence_id: evidence.id,
          evidence_linked: true,
        });
        return { ok: true, result: outcome } as const;
      }

      throw validation(`Unknown promotion target: ${payload.target as string}`);
    });
    if (payload.target === "job") {
      const job = promoted.result as Job;
      const jobId = job.id;
      if (jobId) {
        await this.recordSignalSafely(() =>
          this.signals.record({
            kind: "job_added",
            title: jobAddedTitle(job.name ?? ""),
            subjectKind: "job",
            subjectId: jobId,
            discriminator: jobId,
          }),
        );
      }
    }
    return promoted;
  }

  /** The outcome this quote already supports, if any — core's
   * `promoted_outcome_for`, keyed by source plus normalized content. */
  private async promotedOutcomeFor(
    tx: Pick<StoreWriteTx, "getOutcome" | "listEvidence">,
    evidence: StoredEvidence,
  ): Promise<Outcome | null> {
    if (evidence.outcome_id) {
      const linked = await tx.getOutcome(evidence.outcome_id);
      if (linked) {
        return stripOutcome(linked);
      }
    }
    for (const candidate of await tx.listEvidence()) {
      if (!candidate.outcome_id || !sameQuote(candidate, evidence)) {
        continue;
      }
      const linked = await tx.getOutcome(candidate.outcome_id);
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

  /**
   * Queue a capture made while the sidecar is unreachable. The idempotency key
   * is minted once here, at capture time, so a replay after a lost response
   * stores exactly one record. The intent is validated against the same rules
   * an online write uses, so a queued capture cannot become a stored record the
   * sidecar would have refused.
   */
  async queueCapture(input: {
    job_id: string;
    statement: string;
    importance: number | null;
    satisfaction: number | null;
    step_id?: string | null;
    idempotencyKey?: string;
    jobSnapshot?: Job;
    /** The MCP server this capture was made against, so replay can address it. */
    mcp_url?: string;
  }): Promise<Outcome> {
    if (!(await this.store.getJob(input.job_id))) {
      if (input.jobSnapshot && input.jobSnapshot.id === input.job_id) {
        await this.ensureMirroredJob(input.jobSnapshot);
      } else {
        throw notFound("Job", input.job_id);
      }
    }
    if (input.step_id && !(await this.store.getStep(input.step_id))) {
      throw notFound("Step", input.step_id);
    }
    const record = await enqueueCapture(this.store, {
      id: input.idempotencyKey,
      mcp_url: input.mcp_url ?? "",
      job_id: input.job_id,
      statement: validateName(input.statement, "Outcome statement"),
      importance: validateScore(input.importance, "Importance"),
      satisfaction: validateScore(input.satisfaction, "Satisfaction"),
      step_id: input.step_id ?? null,
    });
    return this.captureOutcome(record);
  }

  /** The captures still waiting to sync, oldest first. */
  async listQueuedCaptures(): Promise<Outcome[]> {
    const records = await listCaptures(this.store);
    return records.map((record) => this.captureOutcome(record));
  }

  /** How many captures are waiting, which is what the badge shows. */
  async countQueuedCaptures(): Promise<number> {
    return countCaptures(this.store);
  }

  /**
   * A capture the sidecar refused while online: it is not retried forever, and
   * it is not dropped. The record is kept as failed so the UI can surface it.
   */
  async failQueuedCapture(id: string, message: string): Promise<void> {
    await failCapture(this.store, id, message);
  }

  /** The captures the sidecar refused, kept so the UI can surface them. */
  async listFailedCaptures(): Promise<Outcome[]> {
    const records = await listFailed(this.store);
    return records.map((record) => this.captureOutcome(record));
  }

  /** Drop a queued capture the person no longer wants, so the badge follows. */
  async discardQueuedCapture(id: string): Promise<void> {
    const record = await this.store.getOutbox(id);
    if (!record) {
      throw notFound("Queued capture", id);
    }
    await this.store.deleteOutbox(id);
    if (record.entity === "outcome" && record.kind === "create" && record.local_id) {
      if (await this.store.getOutcome(record.local_id)) {
        await this.store.deleteScoreSnapshots(record.local_id);
        await this.store.deleteAlternativeLinksForOutcome(record.local_id);
        await this.store.deleteOutcome(record.local_id);
        await this.unlinkEvidence((item) => item.outcome_id === record.local_id, {
          outcome_id: null,
        });
      }
    }
  }

  private captureOutcome(record: OutboxRecord): Outcome {
    const outcome = outcomeFromCapture(record);
    return { ...stripOutcome(outcome), pending: true };
  }

  /**
   * The segments this device's outcomes form (#1291), computed on read with the
   * same rules as core. Nothing is stored: a new score changes the answer.
   */
  async listSegments(jobId?: string): Promise<Segment[]> {
    const [jobs, steps, outcomes] = await Promise.all([
      this.store.listJobs(),
      this.store.listSteps(jobId),
      this.store.listOutcomes(jobId),
    ]);
    const scopedJobs = jobId ? jobs.filter((job) => job.id === jobId) : jobs;
    return clusterStrategy(
      scopedJobs.map(stripJob),
      outcomes.map(stripOutcome),
      steps.map(stripStep),
      { createdAt: nowIso() },
    );
  }

  /** The strategy this device last proposed, or null before any proposal. */
  async getStrategy(jobId?: string): Promise<Strategy | null> {
    const key = jobId ? strategyKey(jobId) : STRATEGY_LATEST;
    const stored = await this.store.getPreference(key);
    return stored === null ? null : (JSON.parse(stored) as Strategy);
  }

  /**
   * Propose the strategy the local canvas supports and remember it under
   * `strategy:<job_id>` plus a latest pointer, so no schema change is needed. A
   * canvas with no evidence has no answer, and that is refused rather than
   * invented.
   */
  async proposeStrategy(jobId?: string): Promise<Strategy> {
    const [segments, jobs, outcomes] = await Promise.all([
      this.listSegments(jobId),
      this.store.listJobs(),
      this.store.listOutcomes(),
    ]);
    const strategy = proposeDomainStrategy(
      segments,
      jobs.map(stripJob),
      outcomes.map(stripOutcome),
      nowIso(),
    );
    if (strategy === null) {
      throw validation(
        "No strategy is supported yet; score outcomes against a job map before asking for one.",
      );
    }
    const encoded = JSON.stringify(strategy);
    await Promise.all([
      this.store.setPreference(strategyKey(jobId), encoded),
      this.store.setPreference(STRATEGY_LATEST, encoded),
    ]);
    return strategy;
  }
}

const STRATEGY_LATEST = "strategy:latest";

function strategyKey(jobId?: string): string {
  return `strategy:${jobId ?? "all"}`;
}
