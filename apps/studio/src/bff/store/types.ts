import type { WriteReceipt } from "../../lib/receipts";
import type {
  Alternative,
  AlternativeLink,
  Conversation,
  MessageFeedback,
  ConversationTurn,
  Evidence,
  Job,
  Observation,
  Outcome,
  ScoreSnapshot,
  Signal,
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

/**
 * One recorded fact in the local inbox. `seq` is storage ordering only, so two
 * signals written in the same millisecond keep the order they were recorded in;
 * the domain `created_at` stays what the feed shows.
 */
export interface StoredSignal extends Signal {
  seq: number;
}

/** What a customer uses today, stored with the same ordering metadata as a job. */
export interface StoredAlternative extends Alternative, OwnedRecord {
  id: string;
  job_id: string;
  name: string;
  kind: NonNullable<Alternative["kind"]>;
  notes: string | null;
  source_kind: string;
  seq: number;
  created_at: string;
  updated_at: string;
}

/** A customer's adequacy rating of one alternative against one outcome. */
export interface StoredAlternativeLink extends AlternativeLink, OwnedRecord {
  outcome_id: string;
  alternative_id: string;
  adequacy: number;
  usage_n: number | null;
  note: string | null;
  seq: number;
  created_at: string;
  updated_at: string;
}

export interface StoredConversation extends Conversation {
  head_id: string | null;
}

export interface StoredTurn extends ConversationTurn {
  message_id: string | null;
  parent_id: string | null;
}

export type NoticeSeverity = "info" | "success" | "warning" | "critical";

export interface StoredNotice {
  id: string;
  severity: NoticeSeverity;
  title: string;
  detail: string;
  context: string | null;
  at: string;
  read: boolean;
  dismissed: boolean;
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

/** One verdict on one reply, as it sits in the store. */
export type StoredFeedback = MessageFeedback;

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

/**
 * One durable receipt, keyed by the record it describes so a write's outcome
 * outlives the toast that announced it.
 */
export interface StoredReceipt extends WriteReceipt {
  seq: number;
}

/** The single-holder claim a drain takes when `navigator.locks` is missing. */
export interface DrainLease {
  holder: string;
  expires_at: number;
}

const ISO_TIMESTAMP_RE =
  /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})$/i;

function parseIsoParts(value: string): { baseMs: number; fraction: string } | null {
  const match = ISO_TIMESTAMP_RE.exec(value.trim());
  if (!match) {
    return null;
  }
  const [, head, rawFraction = "", tz] = match;
  const normalizedTz =
    tz.toUpperCase() === "Z"
      ? "Z"
      : tz.includes(":")
        ? tz
        : `${tz.slice(0, 3)}:${tz.slice(3)}`;
  const baseMs = Date.parse(`${head}${normalizedTz}`);
  if (!Number.isFinite(baseMs)) {
    return null;
  }
  return { baseMs, fraction: rawFraction.padEnd(9, "0").slice(0, 9) };
}

/**
 * Compare two ISO-8601 timestamps across `Z` and `+00:00` representations while
 * preserving sub-millisecond precision (e.g. Python microseconds vs JS ms).
 */
export function compareIsoTimestamps(left: string, right: string): number {
  const a = parseIsoParts(left);
  const b = parseIsoParts(right);
  if (a && b) {
    if (a.baseMs !== b.baseMs) {
      return a.baseMs - b.baseMs;
    }
    return a.fraction < b.fraction ? -1 : a.fraction > b.fraction ? 1 : 0;
  }
  const aMs = Date.parse(left);
  const bMs = Date.parse(right);
  if (Number.isFinite(aMs) && Number.isFinite(bMs) && aMs !== bMs) {
    return aMs - bMs;
  }
  return left < right ? -1 : left > right ? 1 : 0;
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
  /** Optional so historical version-1 exports that predate evidence still import. */
  evidence?: StoredEvidence[];
  observations: Observation[];
  conversations: StoredConversation[];
  turns: StoredTurn[];
  /** Accepted score snapshots, oldest first. Optional so older exports import. */
  score_snapshots?: StoredScoreSnapshot[];
  /** One verdict per reply. Optional so an export written before #414 imports. */
  feedback?: StoredFeedback[];
  /** The catch-up inbox, oldest first. Optional so older exports import. */
  signals?: StoredSignal[];
  /** Alternatives and their adequacy links. Optional so older exports import. */
  alternatives?: StoredAlternative[];
  alternative_links?: StoredAlternativeLink[];
}

const REQUIRED_SNAPSHOT_ARRAYS = [
  "jobs",
  "steps",
  "outcomes",
  "observations",
  "conversations",
  "turns",
] as const;

const OPTIONAL_SNAPSHOT_ARRAYS = [
  "evidence",
  "score_snapshots",
  "feedback",
  "alternatives",
  "alternative_links",
  "signals",
] as const;

/** Collections whose records carry the storage `seq` the restore derives counters from. */
const SEQ_SNAPSHOT_ARRAYS = [
  "jobs",
  "steps",
  "outcomes",
  "evidence",
  "score_snapshots",
  "alternatives",
  "alternative_links",
  "signals",
] as const;

function isSnapshotRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Fail loudly unless ``snapshot`` has the shape `restore` consumes: every
 * required collection present as an array (evidence, score_snapshots, feedback,
 * alternatives, alternative_links, and signals may be absent for historical
 * exports, but when present must be arrays), every record an object carrying its
 * keyPath id (numeric ids allowed only for turns, whose IndexedDB key is
 * numeric/auto-increment; alternative_links carries compound
 * `[outcome_id, alternative_id]`), and a finite `seq` on seq-bearing records.
 * Callers must run this *before* touching the store, so a malformed file can
 * never wipe a good workspace on its way to throwing.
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
  for (const field of OPTIONAL_SNAPSHOT_ARRAYS) {
    if (shape[field] !== undefined && !Array.isArray(shape[field])) {
      throw new TypeError(`workspace snapshot: ${field} must be an array`);
    }
  }
  for (const field of [...REQUIRED_SNAPSHOT_ARRAYS, ...OPTIONAL_SNAPSHOT_ARRAYS] as const) {
    const records = shape[field] as unknown[] | undefined;
    if (!records) continue;
    for (const record of records) {
      if (!isSnapshotRecord(record)) {
        throw new TypeError(`workspace snapshot: ${field} record must be an object`);
      }
      if (field === "alternative_links") {
        if (
          typeof record.outcome_id !== "string" ||
          record.outcome_id.length === 0 ||
          typeof record.alternative_id !== "string" ||
          record.alternative_id.length === 0
        ) {
          throw new TypeError(
            "workspace snapshot: alternative_links record must carry string outcome_id and alternative_id",
          );
        }
      } else {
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
  /** Record one signal by id; fingerprint dedupe happens in the service. */
  putSignal(signal: StoredSignal): Promise<void>;
  /**
   * The inbox, newest first, excluding dismissed rows unless `includeDismissed`
   * is true, optionally only unread and capped at `limit`.
   */
  listSignals(options?: {
    unreadOnly?: boolean;
    limit?: number;
    includeDismissed?: boolean;
  }): Promise<StoredSignal[]>;
  getSignal(id: string): Promise<StoredSignal | undefined>;
  /** Stamp `read_at` (and `dismissed_at` when dismissing) in one store write. */
  stampSignal(
    id: string,
    field: "read_at" | "dismissed_at",
    at: string,
  ): Promise<StoredSignal | undefined>;
  listAlternatives(jobId?: string): Promise<StoredAlternative[]>;
  getAlternative(id: string): Promise<StoredAlternative | undefined>;
  putAlternative(alternative: StoredAlternative): Promise<void>;
  /** Delete one alternative and every link that rates it. */
  deleteAlternative(id: string): Promise<void>;
  listAlternativeLinks(outcomeId?: string): Promise<StoredAlternativeLink[]>;
  putAlternativeLink(link: StoredAlternativeLink): Promise<void>;
  /** Delete one outcome/alternative link; false when it was already gone. */
  deleteAlternativeLink(outcomeId: string, alternativeId: string): Promise<boolean>;
  /** Drop every link for an outcome, matching the outcome delete cascade. */
  deleteAlternativeLinksForOutcome(outcomeId: string): Promise<void>;
  /** Drop every alternative for a job and the links that rate them. */
  deleteAlternativesForJob(jobId: string): Promise<void>;
  listEvidence(jobId?: string): Promise<StoredEvidence[]>;
  getEvidence(id: string): Promise<StoredEvidence | undefined>;
  putEvidence(evidence: StoredEvidence): Promise<void>;
  deleteEvidence(id: string): Promise<void>;
  listObservations(): Promise<Observation[]>;
  putObservation(observation: Observation): Promise<void>;
  deleteObservation(id: string): Promise<void>;
  clearObservations(): Promise<void>;
  listReceipts(): Promise<StoredReceipt[]>;
  getReceipt(recordId: string): Promise<StoredReceipt | undefined>;
  putReceipt(receipt: StoredReceipt): Promise<void>;
  deleteReceipt(recordId: string): Promise<void>;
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
  listFeedback(): Promise<StoredFeedback[]>;
  putFeedback(feedback: StoredFeedback): Promise<void>;
  /**
   * Atomically upsert one feedback row keyed by `message_id` (preserving any
   * existing row's id and removing duplicates). When `requireConversation` is
   * true, checks conversation existence in the same atomic step and returns
   * `null` if the conversation is missing.
   */
  upsertFeedback(
    feedback: StoredFeedback,
    options?: { requireConversation?: boolean },
  ): Promise<StoredFeedback | null>;
  deleteFeedback(id: string): Promise<void>;
  /** Serialize every stored workspace record for export. */
  snapshot(): Promise<WorkspaceSnapshot>;
  /** Replace every stored workspace record with the imported snapshot. */
  restore(snapshot: WorkspaceSnapshot): Promise<void>;
  /**
   * Run a multi-store write inside one atomic, serialized transaction. In
   * IndexedDB this spans `meta`, `jobs`, `steps`, `outcomes`, `evidence`,
   * `score_snapshots`, `outbox`, and `receipts`, so overlapping transactions
   * across tabs queue rather than interleave and any error rolls back every
   * write.
   */
  writeTransaction<T>(run: (tx: StoreWriteTx) => Promise<T>): Promise<T>;
  clearAll(): Promise<void>;
  /** Every notice, newest first. */
  listNotices(): Promise<StoredNotice[]>;
  /** Get one notice by id. */
  getNotice(id: string): Promise<StoredNotice | undefined>;
  /** Upsert one notice. */
  putNotice(notice: StoredNotice): Promise<void>;
  /** Remove one notice permanently. */
  deleteNotice(id: string): Promise<void>;
  /** Mark every notice as read. */
  markAllRead(): Promise<void>;
  close(): void;
}

/**
 * The store surface available inside `LocalStore.writeTransaction`. Every read
 * and write stays bound to the active transaction so there is no gap between
 * check and commit.
 */
export interface StoreWriteTx {
  nextSeq(): Promise<number>;
  getJob(id: string): Promise<StoredJob | undefined>;
  putJob(job: StoredJob): Promise<void>;
  getStep(id: string): Promise<StoredStep | undefined>;
  getOutcome(id: string): Promise<StoredOutcome | undefined>;
  putOutcome(outcome: StoredOutcome): Promise<void>;
  putScoreSnapshot(snapshot: ScoreSnapshot): Promise<void>;
  getEvidence(id: string): Promise<StoredEvidence | undefined>;
  listEvidence(): Promise<StoredEvidence[]>;
  putEvidence(evidence: StoredEvidence): Promise<void>;
  getOutbox(id: string): Promise<OutboxRecord | undefined>;
  enqueueOutbox(record: OutboxRecord): Promise<void>;
  putOutbox(record: OutboxRecord): Promise<void>;
  getReceipt(recordId: string): Promise<StoredReceipt | undefined>;
  listReceipts(): Promise<StoredReceipt[]>;
  putReceipt(receipt: StoredReceipt): Promise<void>;
}

export function bySeq<T extends { seq: number }>(left: T, right: T): number {
  return left.seq - right.seq;
}

/**
 * One secret held in the browser's own store (#1285). The value is ciphertext:
 * the wrapping key is a non-extractable `CryptoKey` in `meta`, so the plaintext
 * never appears in IndexedDB, an export, or `localStorage`.
 */
export interface SecretRecord {
  name: string;
  /** AES-GCM ciphertext of the secret value. */
  ciphertext: ArrayBuffer;
  /** Per-write 12-byte initialisation vector. */
  iv: Uint8Array;
  /** When the secret was last written, as an ISO string. */
  set_at: string;
}
