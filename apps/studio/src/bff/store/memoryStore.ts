import type { Observation, ScoreSnapshot } from "../../types";
import { nowIso } from "../id";
import { StorageWriteGuard } from "./storageFull";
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
  type StoredAlternative,
  type StoredAlternativeLink,
  type StoredConversation,
  type StoredEvidence,
  type StoredFeedback,
  type StoredJob,
  type StoredNotice,
  type StoredOutcome,
  type StoredReceipt,
  type StoredScoreSnapshot,
  type StoredSignal,
  type StoredStep,
  type StoredTurn,
  type WorkspaceSnapshot,
} from "./types";

/** Session-only fallback for browsers that deny IndexedDB. */
export class MemoryLocalStore implements LocalStore {
  readonly durable = false;
  private seq = 0;
  private turnId = 0;
  private readonly jobs = new Map<string, StoredJob>();
  private readonly steps = new Map<string, StoredStep>();
  private readonly outcomes = new Map<string, StoredOutcome>();
  private readonly scoreSnapshots = new Map<string, StoredScoreSnapshot>();
  private readonly signals = new Map<string, StoredSignal>();
  private readonly alternatives = new Map<string, StoredAlternative>();
  private readonly alternativeLinks = new Map<string, StoredAlternativeLink>();
  private readonly evidence = new Map<string, StoredEvidence>();
  private readonly observations = new Map<string, Observation>();
  private readonly conversations = new Map<string, StoredConversation>();
  private readonly feedback = new Map<string, StoredFeedback>();
  private readonly turns: StoredTurn[] = [];
  private readonly drafts = new Map<string, InterviewDraft>();
  private readonly outbox = new Map<string, OutboxRecord>();
  private readonly notices = new Map<string, StoredNotice>();
  private readonly receipts = new Map<string, StoredReceipt>();
  private lease: DrainLease | null = null;
  private readonly preferences = new Map<string, string>();
  private readonly guard = new StorageWriteGuard();
  private txChain: Promise<void> = Promise.resolve();

  // A Map-backed store has no second connection to lose, so it never asks for a
  // reload. The accessors exist to satisfy `LocalStore`.
  readonly needsReload = false;

  onVersionChange(): () => void {
    return () => undefined;
  }

  get storageFull(): boolean {
    return this.guard.storageFull;
  }

  subscribeStorageFull(listener: () => void): () => void {
    return this.guard.subscribe(listener);
  }

  /** One write, guarded so a full origin pauses every later write. */
  private write<T>(run: () => Promise<T>): Promise<T> {
    return this.guard.run(run);
  }

  async getPreference(key: string): Promise<string | null> {
    return this.preferences.get(key) ?? null;
  }

  async setPreference(key: string, value: string | null): Promise<void> {
    if (value === null) this.preferences.delete(key);
    else this.preferences.set(key, value);
  }

  async nextSeq(): Promise<number> {
    return this.write(async () => {
      this.seq += 1;
      return this.seq;
    });
  }

  async listJobs(): Promise<StoredJob[]> {
    return [...this.jobs.values()].sort(bySeq);
  }

  async getJob(id: string): Promise<StoredJob | undefined> {
    return this.jobs.get(id);
  }

  async putJob(job: StoredJob): Promise<void> {
    return this.write(async () => {
      this.jobs.set(job.id, job);
    });
  }

  async deleteJob(id: string): Promise<void> {
    return this.write(async () => {
      this.jobs.delete(id);
    });
  }

  async listSteps(jobId?: string): Promise<StoredStep[]> {
    return [...this.steps.values()]
      .filter((step) => !jobId || step.job_id === jobId)
      .sort((left, right) => left.order - right.order || bySeq(left, right));
  }

  async getStep(id: string): Promise<StoredStep | undefined> {
    return this.steps.get(id);
  }

  async putStep(step: StoredStep): Promise<void> {
    return this.write(async () => {
      this.steps.set(step.id, step);
    });
  }

  async deleteStep(id: string): Promise<void> {
    return this.write(async () => {
      this.steps.delete(id);
    });
  }

  async listOutcomes(jobId?: string): Promise<StoredOutcome[]> {
    return [...this.outcomes.values()]
      .filter((outcome) => !jobId || outcome.job_id === jobId)
      .sort(bySeq);
  }

  async getOutcome(id: string): Promise<StoredOutcome | undefined> {
    return this.outcomes.get(id);
  }

  async putOutcome(outcome: StoredOutcome): Promise<void> {
    return this.write(async () => {
      this.outcomes.set(outcome.id, outcome);
    });
  }

  async deleteOutcome(id: string): Promise<void> {
    return this.write(async () => {
      this.outcomes.delete(id);
    });
  }

  async putScoreSnapshot(snapshot: ScoreSnapshot): Promise<void> {
    return this.write(async () => {
      const seq = await this.nextSeq();
      this.scoreSnapshots.set(snapshot.id, { ...snapshot, seq });
    });
  }

  async listScoreSnapshots(outcomeId?: string): Promise<ScoreSnapshot[]> {
    return [...this.scoreSnapshots.values()]
      .filter((snapshot) => !outcomeId || snapshot.outcome_id === outcomeId)
      .sort((left, right) => left.seq - right.seq);
  }

  async deleteScoreSnapshots(outcomeId: string): Promise<void> {
    return this.write(async () => {
      for (const [id, snapshot] of this.scoreSnapshots) {
        if (snapshot.outcome_id === outcomeId) {
          this.scoreSnapshots.delete(id);
        }
      }
    });
  }

  async putSignal(signal: StoredSignal): Promise<void> {
    return this.write(async () => {
      this.signals.set(signal.id, signal);
    });
  }

  async listSignals(
    options: { unreadOnly?: boolean; limit?: number; includeDismissed?: boolean } = {},
  ): Promise<StoredSignal[]> {
    const rows = [...this.signals.values()]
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
    return options.limit === undefined ? rows : rows.slice(0, options.limit);
  }

  async getSignal(id: string): Promise<StoredSignal | undefined> {
    return this.signals.get(id);
  }

  async stampSignal(
    id: string,
    field: "read_at" | "dismissed_at",
    at: string,
  ): Promise<StoredSignal | undefined> {
    return this.write(async () => {
      const existing = this.signals.get(id);
      if (!existing) {
        return undefined;
      }
      const next: StoredSignal = {
        ...existing,
        read_at: existing.read_at ?? at,
        dismissed_at:
          field === "dismissed_at" ? (existing.dismissed_at ?? at) : existing.dismissed_at,
      };
      this.signals.set(id, next);
      return next;
    });
  }

  async listAlternatives(jobId?: string): Promise<StoredAlternative[]> {
    return [...this.alternatives.values()]
      .filter((alternative) => !jobId || alternative.job_id === jobId)
      .sort(bySeq);
  }

  async getAlternative(id: string): Promise<StoredAlternative | undefined> {
    return this.alternatives.get(id);
  }

  async putAlternative(alternative: StoredAlternative): Promise<void> {
    return this.write(async () => {
      this.alternatives.set(alternative.id, alternative);
    });
  }

  async deleteAlternative(id: string): Promise<void> {
    return this.write(async () => {
      this.alternatives.delete(id);
      for (const [key, link] of this.alternativeLinks) {
        if (link.alternative_id === id) {
          this.alternativeLinks.delete(key);
        }
      }
    });
  }

  async listAlternativeLinks(outcomeId?: string): Promise<StoredAlternativeLink[]> {
    return [...this.alternativeLinks.values()]
      .filter((link) => !outcomeId || link.outcome_id === outcomeId)
      .sort(bySeq);
  }

  async putAlternativeLink(link: StoredAlternativeLink): Promise<void> {
    return this.write(async () => {
      this.alternativeLinks.set(`${link.outcome_id}\u0000${link.alternative_id}`, link);
    });
  }

  async deleteAlternativeLink(outcomeId: string, alternativeId: string): Promise<boolean> {
    return this.write(async () =>
      this.alternativeLinks.delete(`${outcomeId}\u0000${alternativeId}`),
    );
  }

  async deleteAlternativeLinksForOutcome(outcomeId: string): Promise<void> {
    return this.write(async () => {
      for (const [key, link] of this.alternativeLinks) {
        if (link.outcome_id === outcomeId) {
          this.alternativeLinks.delete(key);
        }
      }
    });
  }

  async deleteAlternativesForJob(jobId: string): Promise<void> {
    return this.write(async () => {
      for (const [id, alternative] of this.alternatives) {
        if (alternative.job_id !== jobId) {
          continue;
        }
        this.alternatives.delete(id);
        for (const [key, link] of this.alternativeLinks) {
          if (link.alternative_id === id) {
            this.alternativeLinks.delete(key);
          }
        }
      }
    });
  }

  async listEvidence(jobId?: string): Promise<StoredEvidence[]> {
    return [...this.evidence.values()]
      .filter((record) => !jobId || record.job_id === jobId)
      .sort(bySeq);
  }

  async getEvidence(id: string): Promise<StoredEvidence | undefined> {
    return this.evidence.get(id);
  }

  async putEvidence(evidence: StoredEvidence): Promise<void> {
    return this.write(async () => {
      this.evidence.set(evidence.id, evidence);
    });
  }

  async deleteEvidence(id: string): Promise<void> {
    return this.write(async () => {
      this.evidence.delete(id);
    });
  }

  async listObservations(): Promise<Observation[]> {
    return [...this.observations.values()].sort((left, right) =>
      left.created_at.localeCompare(right.created_at),
    );
  }

  async putObservation(observation: Observation): Promise<void> {
    return this.write(async () => {
      this.observations.set(observation.id, observation);
    });
  }

  async deleteObservation(id: string): Promise<void> {
    return this.write(async () => {
      this.observations.delete(id);
    });
  }

  async clearObservations(): Promise<void> {
    return this.write(async () => {
      this.observations.clear();
    });
  }

  async listReceipts(): Promise<StoredReceipt[]> {
    return [...this.receipts.values()].sort(bySeq);
  }

  async getReceipt(recordId: string): Promise<StoredReceipt | undefined> {
    return this.receipts.get(recordId);
  }

  async putReceipt(receipt: StoredReceipt): Promise<void> {
    return this.write(async () => {
      this.receipts.set(receipt.recordId, receipt);
    });
  }

  async deleteReceipt(recordId: string): Promise<void> {
    return this.write(async () => {
      this.receipts.delete(recordId);
    });
  }

  async enqueueOutbox(record: OutboxRecord): Promise<void> {
    return this.write(async () => {
      this.outbox.set(record.id, record);
    });
  }

  async getOutbox(id: string): Promise<OutboxRecord | undefined> {
    return this.outbox.get(id);
  }

  async putOutbox(record: OutboxRecord): Promise<void> {
    return this.write(async () => {
      this.outbox.set(record.id, record);
    });
  }

  async deleteOutbox(id: string): Promise<void> {
    return this.write(async () => {
      this.outbox.delete(id);
    });
  }

  async listOutbox(): Promise<OutboxRecord[]> {
    return [...this.outbox.values()].sort(byCreated);
  }

  async clearOutbox(): Promise<void> {
    return this.write(async () => {
      this.outbox.clear();
    });
  }

  async listNotices(): Promise<StoredNotice[]> {
    return [...this.notices.values()].sort((left, right) =>
      right.at.localeCompare(left.at),
    );
  }

  async getNotice(id: string): Promise<StoredNotice | undefined> {
    return this.notices.get(id);
  }

  async putNotice(notice: StoredNotice): Promise<void> {
    return this.write(async () => {
      this.notices.set(notice.id, notice);
    });
  }

  async deleteNotice(id: string): Promise<void> {
    return this.write(async () => {
      this.notices.delete(id);
    });
  }

  async markAllRead(): Promise<void> {
    return this.write(async () => {
      for (const notice of this.notices.values()) {
        if (!notice.read) {
          this.notices.set(notice.id, { ...notice, read: true });
        }
      }
    });
  }

  async claimDrainLease(
    holder: string,
    now: number,
    ttlMs: number,
  ): Promise<DrainLease | null> {
    return this.write(async () => {
      if (this.lease && this.lease.holder !== holder && this.lease.expires_at > now) {
        return this.lease;
      }
      this.lease = { holder, expires_at: now + ttlMs };
      return null;
    });
  }

  async renewDrainLease(holder: string, now: number, ttlMs: number): Promise<boolean> {
    return this.write(async () => {
      if (!this.lease || this.lease.holder !== holder) {
        return false;
      }
      this.lease = { holder, expires_at: now + ttlMs };
      return true;
    });
  }

  async releaseDrainLease(holder: string): Promise<boolean> {
    return this.write(async () => {
      if (!this.lease || this.lease.holder !== holder) {
        return false;
      }
      this.lease = null;
      return true;
    });
  }

  async getDrainLease(): Promise<DrainLease | null> {
    return this.lease;
  }

  async listConversations(): Promise<StoredConversation[]> {
    return [...this.conversations.values()].sort((left, right) =>
      right.updated_at.localeCompare(left.updated_at),
    );
  }

  async getConversation(id: string): Promise<StoredConversation | undefined> {
    return this.conversations.get(id);
  }

  async putConversation(conversation: StoredConversation): Promise<void> {
    return this.write(async () => {
      this.conversations.set(conversation.id, conversation);
    });
  }

  async setConversationHead(
    id: string,
    headId: string | null,
  ): Promise<StoredConversation> {
    return this.write(async () => {
      const conversation = this.conversations.get(id);
      if (!conversation) {
        throw new Error(`Conversation ${id} not found`);
      }
      const now = nowIso();
      const next: StoredConversation = {
        ...conversation,
        head_id: headId,
        updated_at: now,
      };
      this.conversations.set(id, next);
      return next;
    });
  }

  async renameConversation(id: string, title: string): Promise<StoredConversation> {
    return this.write(async () => {
      const conversation = this.conversations.get(id);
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
      this.conversations.set(id, next);
      return next;
    });
  }

  async listTurns(conversationId: string): Promise<StoredTurn[]> {
    return this.turns
      .filter((turn) => turn.conversation_id === conversationId)
      .sort((left, right) => {
        // IndexedDB auto-increment turn ids are numbers; memory-created ids
        // are strings. Imported snapshots can carry either.
        const leftId: unknown = left.id;
        const rightId: unknown = right.id;
        if (typeof leftId === "number" && typeof rightId === "number") {
          return leftId - rightId;
        }
        return String(leftId).localeCompare(String(rightId));
      });
  }

  async countTurns(conversationId: string): Promise<number> {
    return this.turns.filter((turn) => turn.conversation_id === conversationId).length;
  }

  async appendTurn(
    turn: Omit<StoredTurn, "id"> & { id?: string },
  ): Promise<StoredTurn> {
    return this.write(async () => {
      this.turnId += 1;
      const stored = { ...turn, id: turn.id ?? String(this.turnId) };
      this.turns.push(stored);
      return stored;
    });
  }

  async conversationTree(conversationId: string): Promise<{
    conversation: StoredConversation;
    messages: StoredTurn[];
    head_id: string | null;
  }> {
    const conversation = this.conversations.get(conversationId);
    if (!conversation) {
      throw new Error(`Conversation ${conversationId} not found`);
    }
    let previous: string | null = null;
    const messages = (await this.listTurns(conversationId)).map((turn) => {
      if (!turn.message_id) {
        turn = { ...turn, message_id: `turn-${turn.id}`, parent_id: previous };
      }
      previous = turn.message_id;
      return turn;
    });
    return {
      conversation,
      messages,
      head_id: conversation.head_id ?? messages[messages.length - 1]?.message_id ?? null,
    };
  }

  async clearTurns(conversationId: string): Promise<void> {
    return this.write(async () => {
      for (let index = this.turns.length - 1; index >= 0; index -= 1) {
        if (this.turns[index].conversation_id === conversationId) {
          this.turns.splice(index, 1);
        }
      }
    });
  }

  async listInterviewDrafts(jobId?: string): Promise<InterviewDraft[]> {
    return [...this.drafts.values()]
      .filter((draft) => !jobId || draft.jobId === jobId)
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  }

  async getInterviewDraft(id: string): Promise<InterviewDraft | undefined> {
    return this.drafts.get(id);
  }

  async putInterviewDraft(draft: InterviewDraft): Promise<void> {
    return this.write(async () => {
      this.drafts.set(draft.id, draft);
    });
  }

  async deleteInterviewDraft(id: string): Promise<void> {
    return this.write(async () => {
      this.drafts.delete(id);
    });
  }

  async deleteConversation(id: string): Promise<void> {
    return this.write(async () => {
      this.conversations.delete(id);
      for (const entry of [...this.feedback.values()]) {
        if (entry.conversation_id === id) {
          this.feedback.delete(entry.id);
        }
      }
      await this.clearTurns(id);
    });
  }

  async listFeedback(): Promise<StoredFeedback[]> {
    return [...this.feedback.values()];
  }

  async putFeedback(entry: StoredFeedback): Promise<void> {
    return this.write(async () => {
      this.feedback.set(entry.id, entry);
    });
  }

  async upsertFeedback(
    entry: StoredFeedback,
    options?: { requireConversation?: boolean },
  ): Promise<StoredFeedback | null> {
    return this.write(async () => {
      if (options?.requireConversation && !this.conversations.has(entry.conversation_id)) {
        return null;
      }
      const existing = [...this.feedback.values()].filter(
        (row) => row.message_id === entry.message_id,
      );
      const id = existing[0]?.id ?? entry.id;
      const stored: StoredFeedback = { ...entry, id };
      for (const duplicate of existing.slice(1)) {
        this.feedback.delete(duplicate.id);
      }
      this.feedback.set(id, stored);
      return stored;
    });
  }

  async deleteFeedback(id: string): Promise<void> {
    return this.write(async () => {
      this.feedback.delete(id);
    });
  }

  async snapshot(): Promise<WorkspaceSnapshot> {
    const jobs = await this.listJobs();
    const steps = await this.listSteps();
    const outcomes = await this.listOutcomes();
    const evidence = await this.listEvidence();
    const observations = await this.listObservations();
    const conversations = await this.listConversations();
    return {
      version: 1,
      jobs,
      steps,
      outcomes,
      evidence,
      observations,
      conversations,
      turns: [...this.turns],
      score_snapshots: [...this.scoreSnapshots.values()].sort(
        (left, right) => left.seq - right.seq,
      ),
      feedback: [...this.feedback.values()],
      signals: [...this.signals.values()].sort((left, right) => left.seq - right.seq),
      alternatives: [...this.alternatives.values()].sort(bySeq),
      alternative_links: [...this.alternativeLinks.values()].sort(bySeq),
    };
  }

  async restore(snapshot: WorkspaceSnapshot): Promise<void> {
    // Validate first, then build every replacement collection before
    // touching the live ones: a malformed snapshot throws while the
    // current workspace is still fully intact.
    assertWorkspaceSnapshotShape(snapshot);
    return this.write(async () => {
      const jobs = new Map(snapshot.jobs.map((job) => [job.id, job]));
      const steps = new Map(snapshot.steps.map((step) => [step.id, step]));
      const outcomes = new Map(snapshot.outcomes.map((outcome) => [outcome.id, outcome]));
      const evidence = new Map(
        (snapshot.evidence ?? []).map((record) => [record.id, record]),
      );
      const observations = new Map(
        snapshot.observations.map((observation) => [observation.id, observation]),
      );
      const conversations = new Map(
        snapshot.conversations.map((conversation) => [conversation.id, conversation]),
      );
      const turns = [...snapshot.turns];
      const scoreSnapshots = new Map(
        (snapshot.score_snapshots ?? []).map((scoreSnapshot) => [scoreSnapshot.id, scoreSnapshot]),
      );
      const feedback = new Map(
        (snapshot.feedback ?? []).map((entry) => [entry.id, entry]),
      );
      const signals = new Map((snapshot.signals ?? []).map((signal) => [signal.id, signal]));
      const alternatives = new Map(
        (snapshot.alternatives ?? []).map((alternative) => [alternative.id, alternative]),
      );
      const alternativeLinks = new Map(
        (snapshot.alternative_links ?? []).map((link) => [
          `${link.outcome_id}\u0000${link.alternative_id}`,
          link,
        ]),
      );
      const seq = Math.max(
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
      const turnId = Math.max(0, ...snapshot.turns.map((turn) => Number(turn.id) || 0));

      // Swap contents only after every replacement has been built.
      this.jobs.clear();
      for (const [id, job] of jobs) this.jobs.set(id, job);
      this.steps.clear();
      for (const [id, step] of steps) this.steps.set(id, step);
      this.outcomes.clear();
      for (const [id, outcome] of outcomes) this.outcomes.set(id, outcome);
      this.evidence.clear();
      for (const [id, record] of evidence) this.evidence.set(id, record);
      this.observations.clear();
      for (const [id, observation] of observations) this.observations.set(id, observation);
      this.conversations.clear();
      for (const [id, conversation] of conversations) this.conversations.set(id, conversation);
      this.turns.length = 0;
      this.turns.push(...turns);
      this.scoreSnapshots.clear();
      for (const [id, scoreSnapshot] of scoreSnapshots) this.scoreSnapshots.set(id, scoreSnapshot);
      this.feedback.clear();
      for (const [id, entry] of feedback) this.feedback.set(id, entry);
      this.signals.clear();
      for (const [id, signal] of signals) this.signals.set(id, signal);
      this.alternatives.clear();
      for (const [id, alternative] of alternatives) this.alternatives.set(id, alternative);
      this.alternativeLinks.clear();
      for (const [key, link] of alternativeLinks) this.alternativeLinks.set(key, link);
      // A snapshot carries no queued intents or receipts, so importing drops
      // them, matching the IndexedDB store's restore.
      this.outbox.clear();
      this.receipts.clear();
      this.lease = null;
      this.seq = seq;
      this.turnId = turnId;
    });
  }

  async writeTransaction<T>(run: (tx: StoreWriteTx) => Promise<T>): Promise<T> {
    const previous = this.txChain;
    let release!: () => void;
    this.txChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await this.write(async () => {
        const savedSeq = this.seq;
        const savedJobs = new Map(this.jobs);
        const savedOutcomes = new Map(this.outcomes);
        const savedScoreSnapshots = new Map(this.scoreSnapshots);
        const savedEvidence = new Map(this.evidence);
        const savedOutbox = new Map(this.outbox);
        const savedReceipts = new Map(this.receipts);
        const tx: StoreWriteTx = {
          nextSeq: () => this.nextSeq(),
          getJob: (id) => this.getJob(id),
          putJob: (job) => this.putJob(job),
          getStep: (id) => this.getStep(id),
          getOutcome: (id) => this.getOutcome(id),
          putOutcome: (outcome) => this.putOutcome(outcome),
          putScoreSnapshot: (snapshot) => this.putScoreSnapshot(snapshot),
          getEvidence: (id) => this.getEvidence(id),
          listEvidence: () => this.listEvidence(),
          putEvidence: (evidence) => this.putEvidence(evidence),
          getOutbox: (id) => this.getOutbox(id),
          enqueueOutbox: (record) => this.enqueueOutbox(record),
          putOutbox: (record) => this.putOutbox(record),
          getReceipt: (recordId) => this.getReceipt(recordId),
          listReceipts: () => this.listReceipts(),
          putReceipt: (receipt) => this.putReceipt(receipt),
        };
        try {
          return await run(tx);
        } catch (error) {
          this.seq = savedSeq;
          this.jobs.clear();
          for (const [k, v] of savedJobs) this.jobs.set(k, v);
          this.outcomes.clear();
          for (const [k, v] of savedOutcomes) this.outcomes.set(k, v);
          this.scoreSnapshots.clear();
          for (const [k, v] of savedScoreSnapshots) this.scoreSnapshots.set(k, v);
          this.evidence.clear();
          for (const [k, v] of savedEvidence) this.evidence.set(k, v);
          this.outbox.clear();
          for (const [k, v] of savedOutbox) this.outbox.set(k, v);
          this.receipts.clear();
          for (const [k, v] of savedReceipts) this.receipts.set(k, v);
          throw error;
        }
      });
    } finally {
      release();
    }
  }

  async clearAll(): Promise<void> {
    return this.write(async () => {
      this.jobs.clear();
      this.steps.clear();
      this.outcomes.clear();
      this.scoreSnapshots.clear();
      this.signals.clear();
      this.alternatives.clear();
      this.alternativeLinks.clear();
      this.evidence.clear();
      this.observations.clear();
      this.conversations.clear();
      this.turns.length = 0;
      this.drafts.clear();
      this.notices.clear();
      this.feedback.clear();
      this.outbox.clear();
      this.receipts.clear();
      this.lease = null;
      this.preferences.clear();
      this.seq = 0;
      this.turnId = 0;
    });
  }

  close(): void {
    /* nothing to release */
  }
}
