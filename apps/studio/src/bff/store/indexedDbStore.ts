import { openDB, type IDBPDatabase } from "idb";

import type { Observation, ScoreSnapshot } from "../../types";
import type { StoredAlternative, StoredAlternativeLink } from "./types";
import { nowIso } from "../id";
import { StorageWriteGuard } from "./storageFull";
import {
  DB_NAME,
  DB_VERSION,
  migrationSteps,
  runIdentityBackfill,
  type MetaValue,
  type StudioDb,
} from "./migrations";
import {
  MAX_CONVERSATION_TITLE,
  assertWorkspaceSnapshotShape,
  byCreated,
  bySeq,
  type DrainLease,
  type InterviewDraft,
  type LocalStore,
  type OutboxRecord,
  type StoreWriteTx,
  type StoredConversation,
  type StoredEvidence,
  type StoredFeedback,
  type StoredJob,
  type StoredNotice,
  type StoredOutcome,
  type StoredReceipt,
  type StoredSignal,
  type StoredStep,
  type StoredTurn,
  type WorkspaceSnapshot,
} from "./types";

export { DB_NAME };

const DRAIN_LEASE_KEY = "drain_lease";

export class IndexedDbLocalStore implements LocalStore {
  readonly durable = true;
  private readonly db: IDBPDatabase<StudioDb>;
  private readonly guard = new StorageWriteGuard();
  private reloadNeeded = false;
  private readonly reloadListeners = new Set<(needsReload: boolean) => void>();

  private constructor(db: IDBPDatabase<StudioDb>) {
    this.db = db;
    // Another tab upgrading to a newer schema asks this connection to move
    // aside; the browser also drops the connection on its own (`close`). Either
    // way this page holds a dead handle and must reload before it writes again.
    db.addEventListener("versionchange", () => this.markNeedsReload());
    db.addEventListener("close", () => this.markNeedsReload());
  }

  static async open(): Promise<IndexedDbLocalStore> {
    const db = await openDB<StudioDb>(DB_NAME, DB_VERSION, {
      upgrade(database, oldVersion, newVersion) {
        // Run the registered ladder from the version the person has up to the
        // one this build ships. A v1 database runs only `MIGRATIONS[2]`; a fresh
        // one runs 1 then 2. `migrationSteps` throws by name if a version has no
        // registered step, so a bump without a migration fails loudly here.
        for (const step of migrationSteps(oldVersion, newVersion ?? DB_VERSION)) {
          step(database);
        }
      },
    });
    const store = new IndexedDbLocalStore(db);
    // The identity backfill (#1294) runs on the open connection because an
    // await inside the upgrade transaction would deactivate it. It runs on
    // every open by design: a run that died partway through the stores left a
    // marker in `meta`, and this call finishes the rest. A finished backfill
    // costs one `meta` read.
    await runIdentityBackfill(db);
    return store;
  }

  get needsReload(): boolean {
    return this.reloadNeeded;
  }

  onVersionChange(listener: (needsReload: boolean) => void): () => void {
    this.reloadListeners.add(listener);
    return () => {
      this.reloadListeners.delete(listener);
    };
  }

  async getPreference(key: string): Promise<string | null> {
    const value = (await this.db.get("meta", `preference:${key}`))?.value;
    return typeof value === "string" ? value : null;
  }

  async setPreference(key: string, value: string | null): Promise<void> {
    const tx = this.db.transaction("meta", "readwrite");
    const storageKey = `preference:${key}`;
    if (value === null) {
      await tx.store.delete(storageKey);
    } else {
      await tx.store.put({ key: storageKey, value });
    }
    await tx.done;
  }

  private markNeedsReload(): void {
    if (this.reloadNeeded) {
      return;
    }
    this.reloadNeeded = true;
    this.db.close();
    for (const listener of this.reloadListeners) {
      listener(true);
    }
  }

  get storageFull(): boolean {
    return this.guard.storageFull;
  }

  subscribeStorageFull(listener: () => void): () => void {
    return this.guard.subscribe(listener);
  }

  /**
   * One write, guarded so a full origin pauses every later write. After the
   * first successful write the store asks the browser to keep this origin's
   * data (#519): under storage pressure an unkept origin may be evicted whole,
   * work included. The ask happens once per store instance and never blocks or
   * fails the write that triggered it; the answer is read back through
   * `navigator.storage.persisted()` where the facts are reported, and a
   * browser without the API simply stays ungranted.
   */
  private persistAsked = false;

  private write<T>(run: () => Promise<T>): Promise<T> {
    return this.guard.run(run).then((result) => {
      this.askPersistOnce();
      return result;
    });
  }

  private askPersistOnce(): void {
    if (this.persistAsked) {
      return;
    }
    this.persistAsked = true;
    try {
      void globalThis.navigator?.storage?.persist?.().catch(() => undefined);
    } catch {
      // A browser that refuses the call synchronously has not granted
      // persistence; `persisted()` keeps reporting that honestly.
    }
  }

  async nextSeq(): Promise<number> {
    return this.write(async () => {
      const tx = this.db.transaction("meta", "readwrite");
      const current = (await tx.store.get("seq"))?.value;
      const next = (typeof current === "number" ? current : 0) + 1;
      await tx.store.put({ key: "seq", value: next });
      await tx.done;
      return next;
    });
  }

  async listJobs(): Promise<StoredJob[]> {
    const jobs = await this.db.getAll("jobs");
    return jobs.sort(bySeq);
  }

  async getJob(id: string): Promise<StoredJob | undefined> {
    return this.db.get("jobs", id);
  }

  async putJob(job: StoredJob): Promise<void> {
    return this.write(async () => {
      await this.db.put("jobs", job);
    });
  }

  async deleteJob(id: string): Promise<void> {
    return this.write(async () => {
      await this.db.delete("jobs", id);
    });
  }

  async listSteps(jobId?: string): Promise<StoredStep[]> {
    const steps = jobId
      ? await this.db.getAllFromIndex("steps", "by-job", jobId)
      : await this.db.getAll("steps");
    return steps.sort((left, right) => left.order - right.order || bySeq(left, right));
  }

  async getStep(id: string): Promise<StoredStep | undefined> {
    return this.db.get("steps", id);
  }

  async putStep(step: StoredStep): Promise<void> {
    return this.write(async () => {
      await this.db.put("steps", step);
    });
  }

  async deleteStep(id: string): Promise<void> {
    return this.write(async () => {
      await this.db.delete("steps", id);
    });
  }

  async listOutcomes(jobId?: string): Promise<StoredOutcome[]> {
    const outcomes = jobId
      ? await this.db.getAllFromIndex("outcomes", "by-job", jobId)
      : await this.db.getAll("outcomes");
    return outcomes.sort(bySeq);
  }

  async getOutcome(id: string): Promise<StoredOutcome | undefined> {
    return this.db.get("outcomes", id);
  }

  async putOutcome(outcome: StoredOutcome): Promise<void> {
    return this.write(async () => {
      await this.db.put("outcomes", outcome);
    });
  }

  async deleteOutcome(id: string): Promise<void> {
    return this.write(async () => {
      await this.db.delete("outcomes", id);
    });
  }

  async putScoreSnapshot(snapshot: ScoreSnapshot): Promise<void> {
    return this.write(async () => {
      const seq = await this.nextSeq();
      await this.db.put("score_snapshots", { ...snapshot, seq });
    });
  }

  async listScoreSnapshots(outcomeId?: string): Promise<ScoreSnapshot[]> {
    const snapshots = outcomeId
      ? await this.db.getAllFromIndex("score_snapshots", "by-outcome", outcomeId)
      : await this.db.getAll("score_snapshots");
    return snapshots.sort((left, right) => left.seq - right.seq);
  }

  async deleteScoreSnapshots(outcomeId: string): Promise<void> {
    return this.write(async () => {
      const tx = this.db.transaction("score_snapshots", "readwrite");
      const keys = await tx.store.index("by-outcome").getAllKeys(outcomeId);
      await Promise.all(keys.map((key) => tx.store.delete(key)));
      await tx.done;
    });
  }

  async putSignal(signal: StoredSignal): Promise<void> {
    return this.write(async () => {
      await this.db.put("signals", signal);
    });
  }

  async listSignals(
    options: { unreadOnly?: boolean; limit?: number; includeDismissed?: boolean } = {},
  ): Promise<StoredSignal[]> {
    const rows = await this.db.getAll("signals");
    const filtered = rows
      .filter(
        (signal) =>
          !signal.suppressed &&
          (options.includeDismissed || signal.dismissed_at == null) &&
          (!options.unreadOnly || signal.read_at == null),
      )
      .sort(
        (left, right) =>
          right.created_at.localeCompare(left.created_at) || right.seq - left.seq,
      );
    return options.limit === undefined ? filtered : filtered.slice(0, options.limit);
  }

  async getSignal(id: string): Promise<StoredSignal | undefined> {
    return this.db.get("signals", id);
  }

  async stampSignal(
    id: string,
    field: "read_at" | "dismissed_at",
    at: string,
  ): Promise<StoredSignal | undefined> {
    return this.write(async () => {
      const tx = this.db.transaction("signals", "readwrite");
      const existing = await tx.store.get(id);
      if (!existing) {
        await tx.done;
        return undefined;
      }
      const next: StoredSignal = {
        ...existing,
        read_at: existing.read_at ?? at,
        dismissed_at:
          field === "dismissed_at" ? (existing.dismissed_at ?? at) : existing.dismissed_at,
      };
      await tx.store.put(next);
      await tx.done;
      return next;
    });
  }
  async listAlternatives(jobId?: string): Promise<StoredAlternative[]> {
    const rows = jobId
      ? await this.db.getAllFromIndex("alternatives", "by-job", jobId)
      : await this.db.getAll("alternatives");
    return rows.sort(bySeq);
  }

  async getAlternative(id: string): Promise<StoredAlternative | undefined> {
    return this.db.get("alternatives", id);
  }

  async putAlternative(alternative: StoredAlternative): Promise<void> {
    return this.write(async () => {
      await this.db.put("alternatives", alternative);
    });
  }

  async deleteAlternative(id: string): Promise<void> {
    return this.write(async () => {
      const tx = this.db.transaction(["alternatives", "alternative_links"], "readwrite");
      const links = tx.objectStore("alternative_links");
      const keys = await links.index("by-alternative").getAllKeys(id);
      await Promise.all(keys.map((key) => links.delete(key)));
      await tx.objectStore("alternatives").delete(id);
      await tx.done;
    });
  }

  async listAlternativeLinks(outcomeId?: string): Promise<StoredAlternativeLink[]> {
    const rows = outcomeId
      ? await this.db.getAllFromIndex("alternative_links", "by-outcome", outcomeId)
      : await this.db.getAll("alternative_links");
    return rows.sort(bySeq);
  }

  async putAlternativeLink(link: StoredAlternativeLink): Promise<void> {
    return this.write(async () => {
      await this.db.put("alternative_links", link);
    });
  }

  async deleteAlternativeLink(outcomeId: string, alternativeId: string): Promise<boolean> {
    return this.write(async () => {
      const key: [string, string] = [outcomeId, alternativeId];
      const existing = await this.db.get("alternative_links", key);
      if (!existing) {
        return false;
      }
      await this.db.delete("alternative_links", key);
      return true;
    });
  }

  async deleteAlternativeLinksForOutcome(outcomeId: string): Promise<void> {
    return this.write(async () => {
      const tx = this.db.transaction("alternative_links", "readwrite");
      const store = tx.store;
      const keys = await store.index("by-outcome").getAllKeys(outcomeId);
      await Promise.all(keys.map((key) => store.delete(key)));
      await tx.done;
    });
  }

  async deleteAlternativesForJob(jobId: string): Promise<void> {
    return this.write(async () => {
      const tx = this.db.transaction(["alternatives", "alternative_links"], "readwrite");
      const alternatives = tx.objectStore("alternatives");
      const links = tx.objectStore("alternative_links");
      const alternativeIds = await alternatives.index("by-job").getAllKeys(jobId);
      for (const alternativeId of alternativeIds) {
        const linkKeys = await links.index("by-alternative").getAllKeys(alternativeId);
        await Promise.all(linkKeys.map((key) => links.delete(key)));
        await alternatives.delete(alternativeId);
      }
      await tx.done;
    });
  }

  async listEvidence(jobId?: string): Promise<StoredEvidence[]> {
    const evidence = jobId
      ? await this.db.getAllFromIndex("evidence", "by-job", jobId)
      : await this.db.getAll("evidence");
    return evidence.sort(bySeq);
  }

  async getEvidence(id: string): Promise<StoredEvidence | undefined> {
    return this.db.get("evidence", id);
  }

  async putEvidence(evidence: StoredEvidence): Promise<void> {
    return this.write(async () => {
      await this.db.put("evidence", evidence);
    });
  }

  async deleteEvidence(id: string): Promise<void> {
    return this.write(async () => {
      await this.db.delete("evidence", id);
    });
  }

  async listReceipts(): Promise<StoredReceipt[]> {
    const receipts = await this.db.getAll("receipts");
    return receipts.sort(bySeq);
  }

  async getReceipt(recordId: string): Promise<StoredReceipt | undefined> {
    return this.db.get("receipts", recordId);
  }

  async putReceipt(receipt: StoredReceipt): Promise<void> {
    return this.write(async () => {
      await this.db.put("receipts", receipt);
    });
  }

  async deleteReceipt(recordId: string): Promise<void> {
    return this.write(async () => {
      await this.db.delete("receipts", recordId);
    });
  }

  async listObservations(): Promise<Observation[]> {
    const observations = await this.db.getAll("observations");
    return observations.sort((left, right) =>
      left.created_at.localeCompare(right.created_at),
    );
  }

  async putObservation(observation: Observation): Promise<void> {
    return this.write(async () => {
      await this.db.put("observations", observation);
    });
  }

  async deleteObservation(id: string): Promise<void> {
    return this.write(async () => {
      await this.db.delete("observations", id);
    });
  }

  async clearObservations(): Promise<void> {
    return this.write(async () => {
      await this.db.clear("observations");
    });
  }

  async enqueueOutbox(record: OutboxRecord): Promise<void> {
    return this.write(async () => {
      await this.db.put("outbox", record);
    });
  }

  async getOutbox(id: string): Promise<OutboxRecord | undefined> {
    return this.db.get("outbox", id);
  }

  async putOutbox(record: OutboxRecord): Promise<void> {
    return this.write(async () => {
      await this.db.put("outbox", record);
    });
  }

  async deleteOutbox(id: string): Promise<void> {
    return this.write(async () => {
      await this.db.delete("outbox", id);
    });
  }

  async listOutbox(): Promise<OutboxRecord[]> {
    const records = await this.db.getAllFromIndex("outbox", "by-created");
    return records.sort(byCreated);
  }

  async clearOutbox(): Promise<void> {
    return this.write(async () => {
      await this.db.clear("outbox");
    });
  }

  async claimDrainLease(
    holder: string,
    now: number,
    ttlMs: number,
  ): Promise<DrainLease | null> {
    return this.write(async () => {
      // One readwrite transaction over `meta` makes read-then-write atomic, so
      // two tabs cannot both see an empty lease and both claim it.
      const tx = this.db.transaction("meta", "readwrite");
      const existing = (await tx.store.get(DRAIN_LEASE_KEY))?.value;
      const lease = isLease(existing) ? existing : null;
      if (lease && lease.holder !== holder && lease.expires_at > now) {
        await tx.done;
        return lease;
      }
      await tx.store.put({
        key: DRAIN_LEASE_KEY,
        value: { holder, expires_at: now + ttlMs },
      });
      await tx.done;
      return null;
    });
  }

  async renewDrainLease(holder: string, now: number, ttlMs: number): Promise<boolean> {
    return this.write(async () => {
      const tx = this.db.transaction("meta", "readwrite");
      const existing = (await tx.store.get(DRAIN_LEASE_KEY))?.value;
      const lease = isLease(existing) ? existing : null;
      if (!lease || lease.holder !== holder) {
        await tx.done;
        return false;
      }
      await tx.store.put({
        key: DRAIN_LEASE_KEY,
        value: { holder, expires_at: now + ttlMs },
      });
      await tx.done;
      return true;
    });
  }

  async releaseDrainLease(holder: string): Promise<boolean> {
    return this.write(async () => {
      const tx = this.db.transaction("meta", "readwrite");
      const existing = (await tx.store.get(DRAIN_LEASE_KEY))?.value;
      const lease = isLease(existing) ? existing : null;
      if (!lease || lease.holder !== holder) {
        await tx.done;
        return false;
      }
      await tx.store.delete(DRAIN_LEASE_KEY);
      await tx.done;
      return true;
    });
  }

  async getDrainLease(): Promise<DrainLease | null> {
    const existing = (await this.db.get("meta", DRAIN_LEASE_KEY))?.value;
    return isLease(existing) ? existing : null;
  }

  async listConversations(): Promise<StoredConversation[]> {
    const conversations = await this.db.getAll("conversations");
    return conversations.sort((left, right) =>
      right.updated_at.localeCompare(left.updated_at),
    );
  }

  async getConversation(id: string): Promise<StoredConversation | undefined> {
    return this.db.get("conversations", id);
  }

  async putConversation(conversation: StoredConversation): Promise<void> {
    return this.write(async () => {
      await this.db.put("conversations", conversation);
    });
  }

  async setConversationHead(
    id: string,
    headId: string | null,
  ): Promise<StoredConversation> {
    return this.write(async () => {
      const conversation = await this.db.get("conversations", id);
      if (!conversation) {
        throw new Error(`Conversation ${id} not found`);
      }
      const now = nowIso();
      const next: StoredConversation = {
        ...conversation,
        head_id: headId,
        updated_at: now,
      };
      await this.db.put("conversations", next);
      return next;
    });
  }

  async renameConversation(id: string, title: string): Promise<StoredConversation> {
    return this.write(async () => {
      const conversation = await this.db.get("conversations", id);
      if (!conversation) {
        throw new Error(`Conversation ${id} not found`);
      }
      const cleaned = title.trim();
      if (!cleaned) {
        throw new Error("A conversation needs a name.");
      }
      const next: StoredConversation = {
        ...conversation,
        title: cleaned.slice(0, MAX_CONVERSATION_TITLE),
        updated_at: nowIso(),
      };
      await this.db.put("conversations", next);
      return next;
    });
  }

  async listTurns(conversationId: string): Promise<StoredTurn[]> {
    return this.db.getAllFromIndex("turns", "by-conversation", conversationId);
  }

  async countTurns(conversationId: string): Promise<number> {
    return this.db.countFromIndex("turns", "by-conversation", conversationId);
  }

  async appendTurn(
    turn: Omit<StoredTurn, "id"> & { id?: string },
  ): Promise<StoredTurn> {
    return this.write(async () => {
      const id = await this.db.add("turns", turn as StoredTurn);
      return { ...turn, id: turn.id ?? String(id) };
    });
  }

  async conversationTree(conversationId: string): Promise<{
    conversation: StoredConversation;
    messages: StoredTurn[];
    head_id: string | null;
  }> {
    const conversation = await this.getConversation(conversationId);
    if (!conversation) {
      throw new Error(`Conversation ${conversationId} not found`);
    }
    const turns = await this.listTurns(conversationId);
    let previous: string | null = null;
    const messages = turns.map((turn) => {
      if (!turn.message_id) {
        turn = { ...turn, message_id: `turn-${turn.id}`, parent_id: previous };
      }
      previous = turn.message_id;
      return turn;
    });
    return {
      conversation,
      messages,
      head_id:
        conversation.head_id ?? messages[messages.length - 1]?.message_id ?? null,
    };
  }

  async clearTurns(conversationId: string): Promise<void> {
    return this.write(async () => {
      const tx = this.db.transaction("turns", "readwrite");
      const keys = await tx.store.index("by-conversation").getAllKeys(conversationId);
      await Promise.all(keys.map((key) => tx.store.delete(key)));
      await tx.done;
    });
  }

  async deleteConversation(id: string): Promise<void> {
    return this.write(async () => {
      // One transaction, so a conversation, its turns and its ratings never
      // diverge: a delete that removed the row but left its turns behind would
      // resurrect them, and a rating must not outlive the thread it describes.
      const tx = this.db.transaction(["conversations", "turns", "feedback"], "readwrite");
      const [keys, feedback] = await Promise.all([
        tx.objectStore("turns").index("by-conversation").getAllKeys(id),
        tx.objectStore("feedback").getAll(),
      ]);
      const feedbackKeys = feedback
        .filter((entry) => entry.conversation_id === id)
        .map((entry) => entry.id);
      await Promise.all([
        tx.objectStore("conversations").delete(id),
        ...keys.map((key) => tx.objectStore("turns").delete(key)),
        ...feedbackKeys.map((key) => tx.objectStore("feedback").delete(key)),
      ]);
      await tx.done;
    });
  }

  async listInterviewDrafts(jobId?: string): Promise<InterviewDraft[]> {
    const drafts = jobId
      ? await this.db.getAllFromIndex("interview_drafts", "by-job", jobId)
      : await this.db.getAll("interview_drafts");
    return drafts.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async getInterviewDraft(id: string): Promise<InterviewDraft | undefined> {
    return this.db.get("interview_drafts", id);
  }

  async putInterviewDraft(draft: InterviewDraft): Promise<void> {
    return this.write(async () => {
      await this.db.put("interview_drafts", draft);
    });
  }

  async deleteInterviewDraft(id: string): Promise<void> {
    return this.write(async () => {
      await this.db.delete("interview_drafts", id);
    });
  }

  async listFeedback(): Promise<StoredFeedback[]> {
    return this.db.getAll("feedback");
  }

  async putFeedback(feedback: StoredFeedback): Promise<void> {
    return this.write(async () => {
      await this.db.put("feedback", feedback);
    });
  }

  async upsertFeedback(
    feedback: StoredFeedback,
    options?: { requireConversation?: boolean },
  ): Promise<StoredFeedback | null> {
    return this.write(async () => {
      const tx = this.db.transaction(["conversations", "feedback"], "readwrite");
      if (options?.requireConversation) {
        const conversation = await tx.objectStore("conversations").get(feedback.conversation_id);
        if (!conversation) {
          await tx.done;
          return null;
        }
      }
      const existing = await tx
        .objectStore("feedback")
        .index("by-message")
        .getAll(feedback.message_id);
      const id = existing[0]?.id ?? feedback.id;
      const stored: StoredFeedback = { ...feedback, id };
      for (const duplicate of existing.slice(1)) {
        await tx.objectStore("feedback").delete(duplicate.id);
      }
      await tx.objectStore("feedback").put(stored);
      await tx.done;
      return stored;
    });
  }

  async deleteFeedback(id: string): Promise<void> {
    return this.write(async () => {
      await this.db.delete("feedback", id);
    });
  }

  async snapshot(): Promise<WorkspaceSnapshot> {
    const [
      jobs,
      steps,
      outcomes,
      evidence,
      observations,
      conversations,
      scoreSnapshots,
      feedback,
      signals,
      alternatives,
      alternativeLinks,
    ] = await Promise.all([
      this.listJobs(),
      this.listSteps(),
      this.listOutcomes(),
      this.listEvidence(),
      this.listObservations(),
      this.listConversations(),
      this.db.getAll("score_snapshots"),
      this.listFeedback(),
      this.db.getAll("signals"),
      this.db.getAll("alternatives"),
      this.db.getAll("alternative_links"),
    ]);
    const turnLists = await Promise.all(
      conversations.map((conversation) => this.listTurns(conversation.id)),
    );
    const turns = turnLists.flat();
    return {
      version: 1,
      jobs,
      steps,
      outcomes,
      evidence,
      observations,
      conversations,
      turns,
      score_snapshots: scoreSnapshots.sort((left, right) => left.seq - right.seq),
      feedback,
      signals: signals.sort(bySeq),
      alternatives: alternatives.sort(bySeq),
      alternative_links: alternativeLinks.sort(bySeq),
    };
  }

  async restore(snapshot: WorkspaceSnapshot): Promise<void> {
    // Validate before touching anything, then clear+put in ONE transaction:
    // a malformed snapshot (or a failing put) aborts the transaction and
    // the previous workspace survives, instead of a committed clearAll
    // followed by a throw.
    assertWorkspaceSnapshotShape(snapshot);
    // `put` throws synchronously for a value IndexedDB cannot clone, and that
    // throw on its own does not abort the transaction the queued clears are
    // part of. Check cloneability before the transaction opens, so the clears
    // never run for a snapshot that cannot be stored. `structuredClone` is in
    // the Vite baseline (Safari 16.4+) and Node's test runtime; an older
    // WebView skips the pre-flight and relies on the explicit abort below.
    if (typeof structuredClone === "function") {
      for (const records of [
        snapshot.jobs,
        snapshot.steps,
        snapshot.outcomes,
        snapshot.evidence ?? [],
        snapshot.observations,
        snapshot.conversations,
        snapshot.turns,
        snapshot.score_snapshots ?? [],
        snapshot.feedback ?? [],
        snapshot.signals ?? [],
        snapshot.alternatives ?? [],
        snapshot.alternative_links ?? [],
      ]) {
        for (const record of records) structuredClone(record);
      }
    }
    return this.write(async () => {
      const activeConversationId = await this.getPreference("active_conversation_id");
      // Clear and refill in one transaction: clearing first in its own
      // transaction would leave the workspace empty if the refill failed.
      const tx = this.db.transaction(
        [
          "meta",
          "jobs",
          "steps",
          "outcomes",
          "evidence",
          "observations",
          "outbox",
          "receipts",
          "conversations",
          "turns",
          "interview_drafts",
          "score_snapshots",
          "feedback",
          "signals",
          "alternatives",
          "alternative_links",
        ],
        "readwrite",
      );
      //: A refused write aborts the transaction, so `done` rejects with the same
      //: failure the refill reports; keep that rejection handled and let the
      //: refill's error win. Wait for the abort to settle before rejecting so a
      //: caller that reads immediately after the failure sees rolled-back data,
      //: not a transaction that is still unwinding on the task queue.
      const done = tx.done;
      done.catch(() => undefined);
      let failed = false;
      let failure: unknown;
      try {
        await Promise.all([
          tx.objectStore("meta").clear(),
          tx.objectStore("jobs").clear(),
          tx.objectStore("steps").clear(),
          tx.objectStore("outcomes").clear(),
          tx.objectStore("evidence").clear(),
          tx.objectStore("observations").clear(),
          tx.objectStore("outbox").clear(),
          tx.objectStore("receipts").clear(),
          tx.objectStore("conversations").clear(),
          tx.objectStore("turns").clear(),
          tx.objectStore("interview_drafts").clear(),
          tx.objectStore("score_snapshots").clear(),
          tx.objectStore("signals").clear(),
          tx.objectStore("alternatives").clear(),
          tx.objectStore("alternative_links").clear(),
          tx.objectStore("feedback").clear(),
        ]);
        if (activeConversationId !== null) {
          await tx.objectStore("meta").put({
            key: "preference:active_conversation_id",
            value: activeConversationId,
          });
        }
        const restoredSeq = Math.max(
          0,
          ...snapshot.jobs.map((job) => job.seq),
          ...snapshot.steps.map((step) => step.seq),
          ...snapshot.outcomes.map((outcome) => outcome.seq),
          ...(snapshot.evidence ?? []).map((record) => record.seq),
          ...(snapshot.score_snapshots ?? []).map((scoreSnapshot) => scoreSnapshot.seq),
          ...(snapshot.signals ?? []).map((signal) => signal.seq),
          ...(snapshot.alternatives ?? []).map((alternative) => alternative.seq),
          ...(snapshot.alternative_links ?? []).map((link) => link.seq),
        );
        if (restoredSeq > 0) {
          await tx.objectStore("meta").put({ key: "seq", value: restoredSeq });
        }
        await Promise.all([
          ...snapshot.jobs.map((job) => tx.objectStore("jobs").put(job)),
          ...snapshot.steps.map((step) => tx.objectStore("steps").put(step)),
          ...snapshot.outcomes.map((outcome) => tx.objectStore("outcomes").put(outcome)),
          ...(snapshot.evidence ?? []).map((record) =>
            tx.objectStore("evidence").put(record),
          ),
          ...snapshot.observations.map((observation) =>
            tx.objectStore("observations").put(observation),
          ),
          ...snapshot.conversations.map((conversation) =>
            tx.objectStore("conversations").put(conversation),
          ),
          ...snapshot.turns.map((turn) => tx.objectStore("turns").put(turn)),
          ...(snapshot.score_snapshots ?? []).map((scoreSnapshot) =>
            tx.objectStore("score_snapshots").put(scoreSnapshot),
          ),
          ...(snapshot.signals ?? []).map((signal) =>
            tx.objectStore("signals").put(signal),
          ),
          ...(snapshot.alternatives ?? []).map((alternative) =>
            tx.objectStore("alternatives").put(alternative),
          ),
          ...(snapshot.alternative_links ?? []).map((link) =>
            tx.objectStore("alternative_links").put(link),
          ),
          ...(snapshot.feedback ?? []).map((entry) =>
            tx.objectStore("feedback").put(entry),
          ),
        ]);
      } catch (error) {
        failed = true;
        failure = error;
        // A synchronous throw from put itself (a value IndexedDB cannot clone)
        // does not abort the transaction, so the clears already queued would
        // commit and still wipe the workspace. Abort explicitly and let the old
        // rows stand. A failed request has already aborted it, so abort() can
        // throw InvalidStateError; the old rows stand either way.
        try {
          tx.abort();
        } catch {
          // Already aborted by a failed request.
        }
      }
      await done.catch(() => undefined);
      if (failed) {
        throw failure;
      }
      await done;
    });
  }

  async writeTransaction<T>(run: (tx: StoreWriteTx) => Promise<T>): Promise<T> {
    return this.write(async () => {
      const tx = this.db.transaction(
        ["meta", "jobs", "steps", "outcomes", "evidence", "score_snapshots", "outbox", "receipts"],
        "readwrite",
      );
      const done = tx.done;
      done.catch(() => undefined);
      let failed = false;
      let failure: unknown;
      let result!: T;
      const adapter: StoreWriteTx = {
        nextSeq: async () => {
          const metaStore = tx.objectStore("meta");
          const current = (await metaStore.get("seq"))?.value;
          const next = (typeof current === "number" ? current : 0) + 1;
          await metaStore.put({ key: "seq", value: next });
          return next;
        },
        getJob: (id) => tx.objectStore("jobs").get(id),
        putJob: async (job) => {
          await tx.objectStore("jobs").put(job);
        },
        getStep: (id) => tx.objectStore("steps").get(id),
        getOutcome: (id) => tx.objectStore("outcomes").get(id),
        putOutcome: async (outcome) => {
          await tx.objectStore("outcomes").put(outcome);
        },
        putScoreSnapshot: async (snapshot) => {
          const seq = await adapter.nextSeq();
          await tx.objectStore("score_snapshots").put({ ...snapshot, seq });
        },
        getEvidence: (id) => tx.objectStore("evidence").get(id),
        listEvidence: async () => {
          const rows = await tx.objectStore("evidence").getAll();
          return rows.sort(bySeq);
        },
        putEvidence: async (evidence) => {
          await tx.objectStore("evidence").put(evidence);
        },
        getOutbox: (id) => tx.objectStore("outbox").get(id),
        enqueueOutbox: async (record) => {
          await tx.objectStore("outbox").put(record);
        },
        putOutbox: async (record) => {
          await tx.objectStore("outbox").put(record);
        },
        getReceipt: (recordId) => tx.objectStore("receipts").get(recordId),
        listReceipts: async () => {
          const rows = await tx.objectStore("receipts").getAll();
          return rows.sort(bySeq);
        },
        putReceipt: async (receipt) => {
          await tx.objectStore("receipts").put(receipt);
        },
      };
      try {
        result = await run(adapter);
      } catch (error) {
        failed = true;
        failure = error;
        try {
          tx.abort();
        } catch {
          /* transaction already aborted or committed */
        }
      }
      await done.catch(() => undefined);
      if (failed) {
        throw failure;
      }
      await done;
      return result;
    });
  }

  async clearAll(): Promise<void> {
    return this.write(async () => {
      const tx = this.db.transaction(
        [
          "meta",
          "jobs",
          "steps",
          "outcomes",
          "evidence",
          "observations",
          "outbox",
          "receipts",
          "conversations",
          "turns",
          "interview_drafts",
          "score_snapshots",
          "notices",
          "feedback",
          "signals",
          "secrets",
          "alternatives",
          "alternative_links",

        ],
        "readwrite",
      );
      await Promise.all([
        tx.objectStore("meta").clear(),
        tx.objectStore("jobs").clear(),
        tx.objectStore("steps").clear(),
        tx.objectStore("outcomes").clear(),
        tx.objectStore("evidence").clear(),
        tx.objectStore("observations").clear(),
        tx.objectStore("outbox").clear(),
        tx.objectStore("receipts").clear(),
        tx.objectStore("conversations").clear(),
        tx.objectStore("turns").clear(),
        tx.objectStore("interview_drafts").clear(),
        tx.objectStore("score_snapshots").clear(),
        tx.objectStore("notices").clear(),
        tx.objectStore("feedback").clear(),
        tx.objectStore("signals").clear(),
        // `meta` held the wrapping key for these, so ciphertext left behind
        // here could never be decrypted again (#1285).
        tx.objectStore("secrets").clear(),
        tx.objectStore("alternatives").clear(),
        tx.objectStore("alternative_links").clear(),

      ]);
      await tx.done;
    });
  }

  async listNotices(): Promise<StoredNotice[]> {
    const notices = await this.db.getAllFromIndex("notices", "by-at");
    return notices.sort((left, right) => right.at.localeCompare(left.at));
  }

  async getNotice(id: string): Promise<StoredNotice | undefined> {
    return this.db.get("notices", id);
  }

  async putNotice(notice: StoredNotice): Promise<void> {
    return this.write(async () => {
      await this.db.put("notices", notice);
    });
  }

  async deleteNotice(id: string): Promise<void> {
    return this.write(async () => {
      await this.db.delete("notices", id);
    });
  }

  async markAllRead(): Promise<void> {
    return this.write(async () => {
      const tx = this.db.transaction("notices", "readwrite");
      const notices = await tx.objectStore("notices").getAll();
      for (const notice of notices) {
        if (!notice.read) {
          await tx.objectStore("notices").put({ ...notice, read: true });
        }
      }
      await tx.done;
    });
  }

  close(): void {
    this.db.close();
  }
}

function isLease(value: MetaValue | undefined): value is DrainLease {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as DrainLease).holder === "string" &&
    typeof (value as DrainLease).expires_at === "number"
  );
}
