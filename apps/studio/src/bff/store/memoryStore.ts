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
  type StoredConversation,
  type StoredEvidence,
  type StoredJob,
  type StoredOutcome,
  type StoredScoreSnapshot,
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
  private readonly evidence = new Map<string, StoredEvidence>();
  private readonly observations = new Map<string, Observation>();
  private readonly conversations = new Map<string, StoredConversation>();
  private readonly turns: StoredTurn[] = [];
  private readonly drafts = new Map<string, InterviewDraft>();
  private readonly outbox = new Map<string, OutboxRecord>();
  private lease: DrainLease | null = null;
  private readonly preferences = new Map<string, string>();
  private readonly guard = new StorageWriteGuard();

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
      .sort((left, right) => left.id.localeCompare(right.id));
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
      await this.clearTurns(id);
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
      const evidence = new Map(snapshot.evidence.map((record) => [record.id, record]));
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
      const seq = Math.max(
        0,
        ...snapshot.jobs.map((job) => job.seq),
        ...snapshot.steps.map((step) => step.seq),
        ...snapshot.outcomes.map((outcome) => outcome.seq),
        ...(snapshot.score_snapshots ?? []).map((scoreSnapshot) => scoreSnapshot.seq),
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
      // A snapshot carries no queued intents, so importing drops them, matching
      // the IndexedDB store's restore.
      this.outbox.clear();
      this.lease = null;
      this.seq = seq;
      this.turnId = turnId;
    });
  }

  async clearAll(): Promise<void> {
    return this.write(async () => {
      this.jobs.clear();
      this.steps.clear();
      this.outcomes.clear();
      this.scoreSnapshots.clear();
      this.evidence.clear();
      this.observations.clear();
      this.conversations.clear();
      this.turns.length = 0;
      this.drafts.clear();
      this.outbox.clear();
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
