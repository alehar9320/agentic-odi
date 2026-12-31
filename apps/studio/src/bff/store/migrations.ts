import type { DBSchema, IDBPDatabase } from "idb";

import type { Observation } from "../../types";
import type { SecretRecord, StoredScoreSnapshot } from "./types";
import type {
  DrainLease,
  InterviewDraft,
  OutboxRecord,
  StoredAlternative,
  StoredAlternativeLink,
  StoredConversation,
  StoredEvidence,
  StoredFeedback,
  StoredJob,
  StoredNotice,
  StoredOutcome,
  StoredReceipt,
  StoredSignal,
  StoredStep,
  StoredTurn,
} from "./types";

export const DB_NAME = "agentic-odi-studio";

/**
 * The schema version this build opens. Raising it without adding a matching
 * `MIGRATIONS` entry is caught by `migrations.test.ts`, so a release can never
 * ship a bump that would throw `ConstraintError` on an existing database.
 */
export const DB_VERSION = 12;

/**
 * How far the identity backfill (#1294) got, recorded in `meta`. A store is
 * named only after its transaction committed, so an open that dies partway
 * through the stores leaves a marker the next open resumes from.
 */
export interface IdentityBackfillState {
  /** The schema version the marker was written for; a bump makes it stale. */
  version: number;
  /** The stores already stamped, in the order they finished. */
  stores: string[];
}

export type MetaValue =
  | number
  | string
  | DrainLease
  | IdentityBackfillState
  // The non-extractable wrapping key for browser-held secrets (#1285).
  | CryptoKey;

/**
 * The database shape, in one place: the store reads it and the migration
 * registry writes it. Keep this in step with `DB_VERSION` — the equality test
 * compares a fresh database against a migrated one on exactly this list.
 */
export interface StudioDb extends DBSchema {
  meta: { key: string; value: { key: string; value: MetaValue } };
  jobs: { key: string; value: StoredJob; indexes: { "by-seq": number } };
  steps: {
    key: string;
    value: StoredStep;
    indexes: { "by-job": string; "by-seq": number };
  };
  outcomes: {
    key: string;
    value: StoredOutcome;
    indexes: { "by-job": string; "by-seq": number };
  };
  evidence: {
    key: string;
    value: StoredEvidence;
    indexes: { "by-job": string; "by-seq": number };
  };
  observations: {
    key: string;
    value: Observation;
    indexes: { "by-created": string };
  };
  outbox: {
    key: string;
    value: OutboxRecord;
    indexes: { "by-state": string; "by-created": string };
  };
  receipts: {
    key: string;
    value: StoredReceipt;
    indexes: { "by-seq": number };
  };
  conversations: {
    key: string;
    value: StoredConversation;
    indexes: { "by-updated": string };
  };
  turns: {
    key: number;
    value: StoredTurn;
    indexes: { "by-conversation": string };
  };
  notices: {
    key: string;
    value: StoredNotice;
    indexes: { "by-at": string };
  };
  interview_drafts: {
    key: string;
    value: InterviewDraft;
    indexes: { "by-updated": string; "by-job": string };
  };
  score_snapshots: {
    key: string;
    value: StoredScoreSnapshot;
    indexes: { "by-outcome": string };
  };
  signals: {
    key: string;
    value: StoredSignal;
    indexes: { "by-created": string };
  };
  secrets: { key: string; value: SecretRecord };
  alternatives: {
    key: string;
    value: StoredAlternative;
    indexes: { "by-job": string; "by-seq": number };
  };
  alternative_links: {
    key: [string, string];
    value: StoredAlternativeLink;
    indexes: { "by-outcome": string; "by-alternative": string; "by-seq": number };
  };
  feedback: {
    key: string;
    value: StoredFeedback;
    indexes: { "by-message": string };
  };
}

/** One step in the ladder. It creates or alters stores; it never clears them. */
export type Migration = (db: IDBPDatabase<StudioDb>) => void;

/** The `meta` key that records which stores the identity backfill stamped. */
export const IDENTITY_BACKFILL_KEY = "identity_backfill";

/** Every store that holds a workspace record and therefore an owner (#1294). */
export const IDENTITY_STORES = [
  "jobs",
  "steps",
  "outcomes",
  "evidence",
  "observations",
  "conversations",
  "turns",
] as const;

/** What a pre-seam record is attributed to: the profile's single local actor. */
export const BACKFILL_IDENTITY = {
  workspace_id: "local",
  created_by: "local",
  updated_by: "local",
} as const;

/**
 * Add identity to a record that predates the seam without overwriting values a
 * newer build already wrote. Pure so the migration test can pin it.
 */
export function stampIdentity<T extends Record<string, unknown>>(
  record: T,
  identity: { workspace_id: string; created_by: string; updated_by: string } = BACKFILL_IDENTITY,
): T & { workspace_id: string; created_by: string; updated_by: string } {
  return { ...identity, ...record } as T & {
    workspace_id: string;
    created_by: string;
    updated_by: string;
  };
}

/**
 * Every migration keyed by the version it produces, so `MIGRATIONS[2]` is what
 * turns a v1 database into a v2 one. The `upgrade` callback runs each step from
 * `oldVersion + 1` to `DB_VERSION`, which is what makes a v1 database upgrade
 * instead of re-running the create-everything body and throwing.
 */
export const MIGRATIONS: Record<number, Migration> = {
  1: (db) => {
    db.createObjectStore("meta", { keyPath: "key" });
    const jobs = db.createObjectStore("jobs", { keyPath: "id" });
    jobs.createIndex("by-seq", "seq");
    const steps = db.createObjectStore("steps", { keyPath: "id" });
    steps.createIndex("by-job", "job_id");
    steps.createIndex("by-seq", "seq");
    const outcomes = db.createObjectStore("outcomes", { keyPath: "id" });
    outcomes.createIndex("by-job", "job_id");
    outcomes.createIndex("by-seq", "seq");
    const observations = db.createObjectStore("observations", {
      keyPath: "id",
    });
    observations.createIndex("by-created", "created_at");
    const conversations = db.createObjectStore("conversations", {
      keyPath: "id",
    });
    conversations.createIndex("by-updated", "updated_at");
    const turns = db.createObjectStore("turns", {
      keyPath: "id",
      autoIncrement: true,
    });
    turns.createIndex("by-conversation", "conversation_id");
  },
  2: (db) => {
    const outbox = db.createObjectStore("outbox", { keyPath: "id" });
    outbox.createIndex("by-state", "state");
    outbox.createIndex("by-created", "created_at");
  },
  3: (db) => {
    // Evidence gets its own store so a capture survives a transport failure
    // like every other canvas write (#512). Ordered by `seq` for the capture
    // order the stream renders until the user reorders it.
    const evidence = db.createObjectStore("evidence", { keyPath: "id" });
    evidence.createIndex("by-job", "job_id");
    evidence.createIndex("by-seq", "seq");
  },
  4: (db) => {
    // A half-finished interview is a draft, not a workspace record: it lives in
    // its own store so a reload can resume it (#402) without it counting as a
    // canvas write or appearing in a snapshot. Ordered by `updatedAt` for the
    // "most recent draft for this job" read, and indexed by job so another job's
    // draft is never restored.
    const drafts = db.createObjectStore("interview_drafts", { keyPath: "id" });
    drafts.createIndex("by-updated", "updatedAt");
    drafts.createIndex("by-job", "jobId");
  },
  5: (db) => {
    // One accepted score state per row, so the browser can show how an outcome's
    // score moved (#1288) without the sidecar. Indexed by outcome so a card reads
    // its own history oldest-first without scanning every row.
    const snapshots = db.createObjectStore("score_snapshots", { keyPath: "id" });
    snapshots.createIndex("by-outcome", "outcome_id");
  },
  6: () => {
    // The identity seam (#1294) adds no store: it stamps `workspace_id`,
    // `created_by` and `updated_by` onto the records every other store already
    // holds. `runIdentityBackfill` does that on the open connection, because a
    // read-then-write inside the upgrade transaction cannot await.
  },
  7: (db) => {
    // "What do customers use today?" (#1289) needs its own stores: alternatives
    // are a job-level inventory, and a link rates one alternative against one
    // outcome. The compound key makes a second link for the same pair an update.
    const alternatives = db.createObjectStore("alternatives", { keyPath: "id" });
    alternatives.createIndex("by-job", "job_id");
    alternatives.createIndex("by-seq", "seq");
    const links = db.createObjectStore("alternative_links", {
      keyPath: ["outcome_id", "alternative_id"],
    });
    links.createIndex("by-outcome", "outcome_id");
    links.createIndex("by-alternative", "alternative_id");
    links.createIndex("by-seq", "seq");
  },
  8: (db) => {
    // Browser-held secrets (#1285): a model key a web-only user can keep on
    // this device. The value is ciphertext under a non-extractable key in
    // `meta`, so a database dump never reveals the plaintext.
    db.createObjectStore("secrets", { keyPath: "name" });
  },
  9: (db) => {
    // The catch-up inbox, recorded locally when there is no sidecar (#1290).
    // Indexed by creation time so the feed orders without scanning every row
    // unnecessarily; `read_at`/`dismissed_at` ride on the row.
    const signals = db.createObjectStore("signals", { keyPath: "id" });
    signals.createIndex("by-created", "created_at");
  },
  10: (db) => {
    // A verdict on a reply is its own store so it survives a reload (#414).
    // `by-message` lets the adapter find the verdict for one reply without
    // reading every row.
    const feedback = db.createObjectStore("feedback", { keyPath: "id" });
    feedback.createIndex("by-message", "message_id");
  },
  11: (db) => {
    // Every canvas write leaves a durable receipt keyed by the record it
    // describes, so a failed save is recoverable from the row instead of
    // vanishing with the toast (#307).
    const receipts = db.createObjectStore("receipts", { keyPath: "recordId" });
    receipts.createIndex("by-seq", "seq");
  },
  12: (db) => {
    // Activity-centre notices (#406): guard creation for safety.
    if (!db.objectStoreNames.contains("notices")) {
      const notices = db.createObjectStore("notices", { keyPath: "id" });
      notices.createIndex("by-at", "at");
    }
  },
};

export function isIdentityBackfillState(
  value: MetaValue | undefined,
): value is IdentityBackfillState {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const state = value as IdentityBackfillState;
  return typeof state.version === "number" && Array.isArray(state.stores);
}

/** What this database has already finished stamping, or null when nothing ran. */
export async function readIdentityBackfill(
  db: IDBPDatabase<StudioDb>,
): Promise<IdentityBackfillState | null> {
  const stored = (await db.get("meta", IDENTITY_BACKFILL_KEY))?.value;
  return isIdentityBackfillState(stored) ? stored : null;
}

/**
 * The stores whose records still have to be stamped, in ladder order. A missing
 * marker, or one written for another schema version, means all of them: only a
 * marker for this version can speak for rows this build reads.
 */
export function pendingIdentityStores(
  state: IdentityBackfillState | null,
): (typeof IDENTITY_STORES)[number][] {
  if (!state || state.version !== DB_VERSION) {
    return [...IDENTITY_STORES];
  }
  return IDENTITY_STORES.filter((name) => !state.stores.includes(name));
}

/**
 * Stamp every record written before the identity seam (#1294). Resumable: each
 * store commits on its own and is then named in the `meta` marker, so an open
 * that dies partway through the stores is finished by the next one instead of
 * being skipped because the schema is already current. Idempotent too: a record
 * that already carries an owner keeps it, so a re-run changes nothing.
 */
export async function runIdentityBackfill(db: IDBPDatabase<StudioDb>): Promise<void> {
  const recorded = await readIdentityBackfill(db);
  let finished = recorded && recorded.version === DB_VERSION ? [...recorded.stores] : [];
  for (const name of pendingIdentityStores(recorded)) {
    const rows = (await db.getAll(name as "jobs")) as unknown as Record<string, unknown>[];
    const tx = db.transaction(name as "jobs", "readwrite");
    for (const row of rows) {
      await tx.store.put(stampIdentity(row) as never);
    }
    await tx.done;
    // Named only once its writes have landed: a marker that ran ahead of its
    // store would tell the next open those rows are done when they are not.
    finished = [...finished, name];
    await db.put("meta", {
      key: IDENTITY_BACKFILL_KEY,
      value: { version: DB_VERSION, stores: finished },
    });
  }
}

/**
 * The steps a database at `oldVersion` runs to reach `newVersion`, in order.
 * Exported so a test can assert the ladder is complete and gapless: a version
 * with no registered step fails here by name instead of mid-upgrade.
 */
export function migrationSteps(oldVersion: number, newVersion: number): Migration[] {
  const steps: Migration[] = [];
  for (let version = oldVersion + 1; version <= newVersion; version += 1) {
    const step = MIGRATIONS[version];
    if (!step) {
      throw new Error(
        `No migration registered for version ${version}; add MIGRATIONS[${version}] before raising DB_VERSION to ${newVersion}.`,
      );
    }
    steps.push(step);
  }
  return steps;
}
