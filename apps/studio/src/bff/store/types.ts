import type {
  Conversation,
  ConversationTurn,
  Evidence,
  Job,
  Observation,
  Outcome,
  ScoreSnapshot,
  Step,
} from "../../types";

/**
 * The sidecar's cap on a conversation title (`UpdateConversationRequest`). The
 * client applies the same number so a name is never silently cut in transit.
 */
export const MAX_CONVERSATION_TITLE = 200;

/**
 * Identity stamped on every local record so an account can adopt the data later
 * without a migration (#1294). `created_by`/`updated_by` are actor ids from the
 * `AuthSession`; today both are the profile's `local` actor.
 */
export interface OwnedRecord {
  /** Absent on a row written before the seam (#1294) or imported from an older
   * export; every new write sets all three. */
  workspace_id?: string;
  created_by?: string;
  updated_by?: string;
}

export interface StoredJob extends Job, OwnedRecord {
  id: string;
  name: string;
  description: string;
  seq: number;
  created_at: string;
  updated_at: string;
}

export interface StoredStep extends Step, OwnedRecord {
  id: string;
  job_id: string;
  name: string;
  order: number;
  seq: number;
  created_at: string;
  updated_at: string;
}

export interface StoredOutcome extends Outcome, OwnedRecord {
  id: string;
  job_id: string;
  statement: string;
  importance: number | null;
  satisfaction: number | null;
  opportunity_score: number | null;
  step_id: string | null;
  seq: number;
  created_at: string;
  updated_at: string;
}

export interface StoredEvidence extends Evidence, OwnedRecord {
  id: string;
  seq: number;
  created_at: string;
  updated_at: string;
}

/**
 * One accepted score state, with the monotonic `seq` that keeps two snapshots
 * taken in the same millisecond in the order they were accepted. `ScoreSnapshot`
 * is the domain shape; `seq` is storage ordering only.
 */
export interface StoredScoreSnapshot extends ScoreSnapshot {
  seq: number;
}

export interface StoredConversation extends Conversation {
  head_id: string | null;
}

export interface StoredTurn extends ConversationTurn {
  message_id: string | null;
  parent_id: string | null;
}

/**
 * A half-finished interview, kept so a reload resumes it (#402).
 *
 * This is the storage shape, not a domain type: it holds the answers the
 * conductor collected and the question it was on, and nothing about what an
 * answer means. `jobId` scopes it — a draft for another job is never shown.
 */
export interface InterviewDraft {
  id: string;
  jobId: string;
  answers: Record<string, string | number>;
  index: number;
  updatedAt: string;
}

export type OutboxKind = "create" | "update" | "delete";
export type OutboxEntity = "job" | "step" | "outcome" | "evidence";
export type OutboxState =
  | "pending"
  | "sending"
  | "acknowledged"
  | "failed"
  | "conflict";

/**
 * One queued write. `id` doubles as the idempotency key so a retry replays the
 * same intent; `local_id`/`server_id` let the drain rewrite a child's parent
 * reference once the parent is acknowledged.
 */
export interface OutboxRecord {
  id: string;
  kind: OutboxKind;
  entity: OutboxEntity;
  local_id: string | null;
  server_id: string | null;
  payload: unknown;
  depends_on: string[];
  state: OutboxState;
  attempts: number;
  last_error: string | null;
  created_at: string;
  acknowledged_at: string | null;
}

/** The single-holder claim a drain takes when `navigator.locks` is missing. */
export interface DrainLease {
  holder: string;
  expires_at: number;
}

export function byCreated<T extends { created_at: string; id: string }>(
  left: T,
  right: T,
): number {
  return left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id);
}

export interface WorkspaceSnapshot {
  version: number;
  jobs: StoredJob[];
  steps: StoredStep[];
  outcomes: StoredOutcome[];
  evidence: StoredEvidence[];
  observations: Observation[];
  conversations: StoredConversation[];
  turns: StoredTurn[];
  /** Accepted score snapshots, oldest first. Optional so older exports import. */
  score_snapshots?: StoredScoreSnapshot[];
}

const REQUIRED_SNAPSHOT_ARRAYS = [
  "jobs",
  "steps",
  "outcomes",
  "evidence",
  "observations",
  "conversations",
  "turns",
] as const;

/** Collections whose records carry the storage `seq` the restore derives counters from. */
const SEQ_SNAPSHOT_ARRAYS = ["jobs", "steps", "outcomes", "evidence", "score_snapshots"] as const;

function isSnapshotRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Fail loudly unless ``snapshot`` has the shape `restore` consumes: every
 * required collection present as an array, every record an object carrying
 * its keyPath id (numeric ids allowed only for turns, whose IndexedDB key
 * is numeric/auto-increment), and a finite `seq` on seq-bearing records.
 * Callers must run this *before* touching the store, so a malformed file
 * can never wipe a good workspace on its way to throwing.
 */
export function assertWorkspaceSnapshotShape(snapshot: WorkspaceSnapshot): void {
  if (!isSnapshotRecord(snapshot)) {
    throw new TypeError("workspace snapshot: expected an object");
  }
  const shape = snapshot as unknown as Record<string, unknown>;
  for (const field of REQUIRED_SNAPSHOT_ARRAYS) {
    if (!Array.isArray(shape[field])) {
      throw new TypeError(`workspace snapshot: ${field} must be an array`);
    }
  }
  if (shape.score_snapshots !== undefined && !Array.isArray(shape.score_snapshots)) {
    throw new TypeError("workspace snapshot: score_snapshots must be an array");
  }
  for (const field of [...REQUIRED_SNAPSHOT_ARRAYS, "score_snapshots"] as const) {
    const records = shape[field] as unknown[] | undefined;
    if (!records) continue;
    for (const record of records) {
      if (!isSnapshotRecord(record)) {
        throw new TypeError(`workspace snapshot: ${field} record must be an object`);
      }
      const id = record.id;
      const idOk =
        field === "turns"
          ? (typeof id === "string" && id.length > 0) ||
            (typeof id === "number" && Number.isFinite(id))
          : typeof id === "string" && id.length > 0;
      if (!idOk) {
        throw new TypeError(
          `workspace snapshot: ${field} record must carry a ${field === "turns" ? "string or numeric" : "string"} id`,
        );
      }
      if (
        (SEQ_SNAPSHOT_ARRAYS as readonly string[]).includes(field) &&
        (typeof record.seq !== "number" || !Number.isFinite(record.seq))
      ) {
        throw new TypeError(`workspace snapshot: ${field} record must carry a numeric seq`);
      }
    }
  }
}

/**
 * The persistence boundary for local-first studio data.
 *
 * Implementations own ordering metadata (`seq`) so the service can mirror the
 * insertion order the Python repository guarantees without knowing whether the
 * bytes live in IndexedDB or a test-only Map.
 */
export interface LocalStore {
  readonly durable: boolean;
  /**
   * True once a write was refused for lack of space. While it holds, a write
   * throws before it touches the store; reads keep working, so the work that is
   * already there stays exportable.
   */
  readonly storageFull: boolean;
  /** Called when `storageFull` flips. Returns the unsubscribe function. */
  subscribeStorageFull(listener: () => void): () => void;
  /**
   * True once another tab has upgraded the schema past what this page can
   * write, or the browser dropped the connection. The app must reload before
   * using the store again; a memory-only store never needs a reload.
   */
  readonly needsReload: boolean;
  /**
   * Subscribe to the reload guard. The listener is called with `true` when the
   * connection closes under a schema change. Returns an unsubscribe function.
   */
  onVersionChange(listener: (needsReload: boolean) => void): () => void;
  getPreference(key: string): Promise<string | null>;
  setPreference(key: string, value: string | null): Promise<void>;
  nextSeq(): Promise<number>;
  listJobs(): Promise<StoredJob[]>;
  getJob(id: string): Promise<StoredJob | undefined>;
  putJob(job: StoredJob): Promise<void>;
  deleteJob(id: string): Promise<void>;
  listSteps(jobId?: string): Promise<StoredStep[]>;
  getStep(id: string): Promise<StoredStep | undefined>;
  putStep(step: StoredStep): Promise<void>;
  deleteStep(id: string): Promise<void>;
  listOutcomes(jobId?: string): Promise<StoredOutcome[]>;
  getOutcome(id: string): Promise<StoredOutcome | undefined>;
  putOutcome(outcome: StoredOutcome): Promise<void>;
  deleteOutcome(id: string): Promise<void>;
  /** Append one accepted score snapshot; the store assigns its ordering `seq`. */
  putScoreSnapshot(snapshot: ScoreSnapshot): Promise<void>;
  /** A single outcome's snapshots oldest-first, or every snapshot when omitted. */
  listScoreSnapshots(outcomeId?: string): Promise<ScoreSnapshot[]>;
  /** Drop every snapshot for an outcome, matching the outcome delete cascade. */
  deleteScoreSnapshots(outcomeId: string): Promise<void>;
  listEvidence(jobId?: string): Promise<StoredEvidence[]>;
  getEvidence(id: string): Promise<StoredEvidence | undefined>;
  putEvidence(evidence: StoredEvidence): Promise<void>;
  deleteEvidence(id: string): Promise<void>;
  listObservations(): Promise<Observation[]>;
  putObservation(observation: Observation): Promise<void>;
  deleteObservation(id: string): Promise<void>;
  clearObservations(): Promise<void>;
  enqueueOutbox(record: OutboxRecord): Promise<void>;
  getOutbox(id: string): Promise<OutboxRecord | undefined>;
  putOutbox(record: OutboxRecord): Promise<void>;
  deleteOutbox(id: string): Promise<void>;
  listOutbox(): Promise<OutboxRecord[]>;
  clearOutbox(): Promise<void>;
  /**
   * Claim the drain for `holder`, or return the live lease when someone else
   * holds it. A lease past `now` is stale and is replaced. The read and the
   * write happen in one transaction so two tabs cannot both claim it.
   */
  claimDrainLease(holder: string, now: number, ttlMs: number): Promise<DrainLease | null>;
  /** Extend a lease this holder owns; false when it was reclaimed or released. */
  renewDrainLease(holder: string, now: number, ttlMs: number): Promise<boolean>;
  /** Release a lease this holder owns; false when it was already gone. */
  releaseDrainLease(holder: string): Promise<boolean>;
  getDrainLease(): Promise<DrainLease | null>;
  listConversations(): Promise<StoredConversation[]>;
  getConversation(id: string): Promise<StoredConversation | undefined>;
  putConversation(conversation: StoredConversation): Promise<void>;
  setConversationHead(id: string, headId: string | null): Promise<StoredConversation>;
  /** Give a thread a new name. An unknown id throws rather than writing a row. */
  renameConversation(id: string, title: string): Promise<StoredConversation>;
  listTurns(conversationId: string): Promise<ConversationTurn[]>;
  /** How much a conversation holds, without reading every turn. */
  countTurns(conversationId: string): Promise<number>;
  appendTurn(turn: Omit<StoredTurn, "id"> & { id?: string }): Promise<StoredTurn>;
  clearTurns(conversationId: string): Promise<void>;
  /** Remove a conversation and its turns together, as one unit. */
  deleteConversation(id: string): Promise<void>;
  conversationTree(conversationId: string): Promise<{
    conversation: StoredConversation;
    messages: StoredTurn[];
    head_id: string | null;
  }>;
  listInterviewDrafts(jobId?: string): Promise<InterviewDraft[]>;
  getInterviewDraft(id: string): Promise<InterviewDraft | undefined>;
  putInterviewDraft(draft: InterviewDraft): Promise<void>;
  deleteInterviewDraft(id: string): Promise<void>;
  /** Serialize every stored workspace record for export. */
  snapshot(): Promise<WorkspaceSnapshot>;
  /** Replace every stored workspace record with the imported snapshot. */
  restore(snapshot: WorkspaceSnapshot): Promise<void>;
  clearAll(): Promise<void>;
  close(): void;
}

export function bySeq<T extends { seq: number }>(left: T, right: T): number {
  return left.seq - right.seq;
}
