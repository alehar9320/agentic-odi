import type {
  Conversation,
  ConversationSummary,
  ConversationTurn,
  FeedbackSummary,
  LatestConversation,
  MessageFeedback,
  Observation,
  ObservationKind,
  ObservationStatus,
  ObservationSubjectType,
} from "../../types";
import { LocalAnonymousSession, type AuthSession } from "../auth/session";
import { notFound, validation } from "../errors";
import { newId, nowIso } from "../id";
import type {
  LocalStore,
  StoredConversation,
  StoredFeedback,
  StoredTurn,
} from "../store/types";

const OBSERVATION_KINDS = new Set<ObservationKind>([
  "career",
  "opportunity",
  "business",
  "customer",
  "constraint",
  "decision",
  "stakeholder",
  "evidence",
  "preference",
  "other",
]);
const OBSERVATION_STATUSES = new Set<ObservationStatus>([
  "suggested",
  "confirmed",
  "dismissed",
]);
const OBSERVATION_SUBJECT_TYPES = new Set<ObservationSubjectType>([
  "job",
  "step",
  "outcome",
  "evidence",
]);
const TURN_ROLES = new Set<ConversationTurn["role"]>([
  "user",
  "assistant",
  "system",
  "tool",
]);
const MAX_TEXT = 2000;
const MAX_CONTEXT_TEXT = 500;
const MAX_CONTEXT_CHARS = 4000;
const MAX_SUGGESTED_IN_CONTEXT = 10;
/** How many threads the history list carries; the switcher UI (#408) owns paging. */
const MAX_CONVERSATIONS = 20;

/** Midnight UTC on the first of the current month, as an ISO string. */
function monthStart(): string {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString();
}

function cleanText(text: string): string {
  const cleaned = text.trim();
  if (!cleaned) {
    throw validation("Observation text cannot be empty.");
  }
  if (cleaned.length > MAX_TEXT) {
    throw validation(`Observation text cannot exceed ${MAX_TEXT} characters.`);
  }
  return cleaned;
}

function cleanKind(kind: string): ObservationKind {
  if (!OBSERVATION_KINDS.has(kind as ObservationKind)) {
    throw validation(`Unknown observation kind: ${kind}.`);
  }
  return kind as ObservationKind;
}

function cleanStatus(status: string): ObservationStatus {
  if (!OBSERVATION_STATUSES.has(status as ObservationStatus)) {
    throw validation(`Unknown observation status: ${status}.`);
  }
  return status as ObservationStatus;
}

function cleanConfidence(confidence: number): number {
  if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) {
    throw validation("Confidence must be between 0 and 1.");
  }
  return confidence;
}

function cleanData(data: Record<string, unknown> | undefined): Record<string, unknown> {
  return data ?? {};
}

function cleanSubject(
  subjectType: ObservationSubjectType | null | undefined,
  subjectId: string | null | undefined,
): { subject_type: ObservationSubjectType | null; subject_id: string | null } {
  if ((subjectType ?? null) === null && (subjectId ?? null) === null) {
    return { subject_type: null, subject_id: null };
  }
  if (!subjectType) {
    throw validation("A subject id requires a subject type.");
  }
  if (!OBSERVATION_SUBJECT_TYPES.has(subjectType)) {
    throw validation(`Unknown observation subject type: ${subjectType}.`);
  }
  const trimmed = subjectId?.trim();
  if (!trimmed) {
    throw validation("A subject type requires a non-empty subject id.");
  }
  return { subject_type: subjectType, subject_id: trimmed };
}

export class LocalMemoryService {
  constructor(
    private readonly store: LocalStore,
    private readonly session: AuthSession = new LocalAnonymousSession(),
  ) {}

  /** The owner a new memory record carries (#1294). */
  private async owned(): Promise<{ workspace_id: string; created_by: string; updated_by: string }> {
    const [workspace_id, actor] = await Promise.all([
      this.session.workspaceId(),
      this.session.actor(),
    ]);
    return { workspace_id, created_by: actor.id, updated_by: actor.id };
  }

  private async editor(): Promise<{ updated_by: string }> {
    const actor = await this.session.actor();
    return { updated_by: actor.id };
  }

  async listObservations(
    includeDismissed = false,
    subject?: { subject_type?: string | null; subject_id?: string | null },
  ): Promise<Observation[]> {
    let observations = await this.store.listObservations();
    if (!includeDismissed) {
      observations = observations.filter(
        (observation) => observation.status !== "dismissed",
      );
    }
    if (subject?.subject_type) {
      observations = observations.filter(
        (observation) => observation.subject_type === subject.subject_type,
      );
    }
    if (subject?.subject_id) {
      observations = observations.filter(
        (observation) => observation.subject_id === subject.subject_id,
      );
    }
    return observations;
  }

  async addObservation(input: {
    kind: string;
    text: string;
    data?: Record<string, unknown>;
    confidence?: number;
    confirmed?: boolean;
    subject_type?: ObservationSubjectType | null;
    subject_id?: string | null;
  }): Promise<Observation> {
    const now = nowIso();
    const subject = cleanSubject(input.subject_type, input.subject_id);
    const text = cleanText(input.text);
    const existing = (await this.store.listObservations()).find(
      (observation) =>
        observation.subject_type === subject.subject_type &&
        observation.subject_id === subject.subject_id &&
        observation.text === text,
    );
    if (existing) {
      // The same claim about the same subject is one row: refresh the
      // confidence and the timestamp instead of duplicating it.
      const refreshed: Observation = {
        ...existing,
        ...(await this.editor()),
        confidence: cleanConfidence(input.confidence ?? existing.confidence),
        updated_at: now,
      };
      await this.store.putObservation(refreshed);
      return refreshed;
    }
    const observation: Observation = {
      ...(await this.owned()),
      id: newId(),
      kind: cleanKind(input.kind),
      category: cleanKind(input.kind),
      text,
      data: cleanData(input.data),
      status: input.confirmed ? "confirmed" : "suggested",
      confidence: cleanConfidence(input.confidence ?? 0.5),
      source_turn: null,
      subject_type: subject.subject_type,
      subject_id: subject.subject_id,
      created_at: now,
      updated_at: now,
    };
    await this.store.putObservation(observation);
    return observation;
  }

  async updateObservation(
    observationId: string,
    input: {
      text?: string;
      status?: string;
      data?: Record<string, unknown>;
      confidence?: number;
    },
  ): Promise<Observation> {
    const existing = (await this.store.listObservations()).find(
      (observation) => observation.id === observationId,
    );
    if (!existing) {
      throw notFound("Observation", observationId);
    }
    const next: Observation = {
      ...existing,
      ...(await this.editor()),
      text: input.text === undefined ? existing.text : cleanText(input.text),
      status:
        input.status === undefined ? existing.status : cleanStatus(input.status),
      data: input.data === undefined ? existing.data : cleanData(input.data),
      confidence:
        input.confidence === undefined
          ? existing.confidence
          : cleanConfidence(input.confidence),
      updated_at: nowIso(),
    };
    await this.store.putObservation(next);
    return next;
  }

  async deleteObservation(observationId: string): Promise<{ ok: boolean }> {
    const exists = (await this.store.listObservations()).some(
      (observation) => observation.id === observationId,
    );
    if (!exists) {
      throw notFound("Observation", observationId);
    }
    await this.store.deleteObservation(observationId);
    return { ok: true };
  }

  async clearMemory(): Promise<{ ok: boolean }> {
    await this.store.clearObservations();
    const conversations = await this.store.listConversations();
    for (const conversation of conversations) {
      await this.store.clearTurns(conversation.id);
      // The row itself (title = first user message) must go too, matching
      // the server-side clear, or the thread list survives "forget everything".
      await this.store.deleteConversation(conversation.id);
    }
    // Forget everything clears the ratings too: a verdict belongs to the reply
    // it was left on, and `docs/living-studio.md` promises this button clears
    // it. One delete per row, so unrelated workspace data stays.
    for (const feedback of await this.store.listFeedback()) {
      await this.store.deleteFeedback(feedback.id);
    }
    await this.store.setPreference("active_conversation_id", null);
    return { ok: true };
  }

  async createConversation(title = ""): Promise<Conversation> {
    const now = nowIso();
    const conversation: StoredConversation = {
      ...(await this.owned()),
      id: newId(),
      title: title.trim(),
      created_at: now,
      updated_at: now,
      head_id: null,
    };
    await this.store.putConversation(conversation);
    return conversation;
  }

  async getConversation(id: string): Promise<StoredConversation | undefined> {
    return this.store.getConversation(id);
  }

  /** The recent threads, most recent touch first, with their size. */
  async listConversations(): Promise<ConversationSummary[]> {
    const conversations = await this.store.listConversations();
    const recent = conversations.slice(0, MAX_CONVERSATIONS);
    return Promise.all(
      recent.map(async (conversation) => ({
        ...conversation,
        turn_count: await this.store.countTurns(conversation.id),
      })),
    );
  }

  async setConversationHead(
    id: string,
    headId: string | null,
  ): Promise<Conversation> {
    return this.store.setConversationHead(id, headId);
  }

  /**
   * Give a thread a new name. The title is trimmed and capped at 200 characters,
   * matching the sidecar's `update_title`; an empty name is rejected rather than
   * stored, and an unknown id is a not-found.
   */
  async renameConversation(id: string, title: string): Promise<Conversation> {
    const cleaned = title.trim().slice(0, 200);
    if (!cleaned) {
      throw validation("A conversation name cannot be empty.");
    }
    if (!(await this.store.getConversation(id))) {
      throw notFound("Conversation", id);
    }
    return this.store.renameConversation(id, cleaned);
  }

  /** Remove a thread and its turns; an unknown id is a not-found, not a no-op. */
  async deleteConversation(id: string): Promise<{ ok: boolean }> {
    if (!(await this.store.getConversation(id))) {
      throw notFound("Conversation", id);
    }
    await this.store.deleteConversation(id);
    return { ok: true };
  }

  /** The verdicts stored for one conversation, newest first. */
  async listFeedback(conversationId?: string): Promise<MessageFeedback[]> {
    const rows = await this.store.listFeedback();
    const scoped = conversationId
      ? rows.filter((row) => row.conversation_id === conversationId)
      : rows;
    return scoped.sort((left, right) => right.created_at.localeCompare(left.created_at));
  }

  /**
   * Store one verdict on one reply, replacing any earlier verdict for that
   * reply. `message_id` is unique, so a second rating overwrites the first.
   */
  async recordFeedback(input: {
    conversation_id: string;
    message_id: string;
    type: "positive" | "negative";
    comment?: string | null;
  }): Promise<MessageFeedback> {
    const conversation = await this.store.getConversation(input.conversation_id);
    if (!conversation) {
      throw notFound("Conversation", input.conversation_id);
    }
    if (input.type !== "positive" && input.type !== "negative") {
      throw validation(`Unknown feedback type: ${String(input.type)}.`);
    }
    const existing = (await this.store.listFeedback()).find(
      (row) => row.message_id === input.message_id,
    );
    const comment = input.comment?.trim() ? input.comment.trim().slice(0, MAX_CONTEXT_TEXT) : null;
    const feedback: StoredFeedback = {
      // The id comes from the reply, so two first ratings that race write the
      // same key and one row wins instead of two rows for one message. An
      // earlier verdict keeps the id it was stored under.
      id: existing?.id ?? `feedback-${input.message_id}`,
      conversation_id: input.conversation_id,
      message_id: input.message_id,
      type: input.type,
      comment,
      created_at: nowIso(),
    };
    await this.store.putFeedback(feedback);
    return feedback;
  }

  /** Counts by verdict for the current month, computed from rows only. */
  async feedbackSummary(since?: string): Promise<FeedbackSummary> {
    const start = since ?? monthStart();
    const rows = await this.store.listFeedback();
    const summary: FeedbackSummary = { positive: 0, negative: 0 };
    for (const row of rows) {
      if (row.created_at >= start) {
        summary[row.type] += 1;
      }
    }
    return summary;
  }

  async latestConversation(): Promise<LatestConversation> {
    const conversations = await this.store.listConversations();
    const conversation = conversations[0] ?? null;
    if (!conversation) {
      return { conversation: null, turns: [] };
    }
    return {
      conversation,
      turns: await this.store.listTurns(conversation.id),
    };
  }

  async conversationTree(
    conversationId: string,
  ): Promise<{ conversation: StoredConversation; messages: StoredTurn[]; head_id: string | null }> {
    return this.store.conversationTree(conversationId);
  }

  async listTurns(conversationId: string): Promise<ConversationTurn[]> {
    if (!(await this.store.getConversation(conversationId))) {
      throw notFound("Conversation", conversationId);
    }
    return this.store.listTurns(conversationId);
  }

  async appendTurn(
    conversationId: string,
    role: ConversationTurn["role"],
    content: string,
    messageId?: string | null,
    parentId?: string | null,
  ): Promise<ConversationTurn> {
    if (!TURN_ROLES.has(role)) {
      throw validation(`Unknown turn role: ${role}.`);
    }
    const conversation = await this.store.getConversation(conversationId);
    if (!conversation) {
      throw notFound("Conversation", conversationId);
    }
    const turn = await this.store.appendTurn({
      conversation_id: conversationId,
      role,
      content,
      created_at: nowIso(),
      message_id: messageId ?? null,
      parent_id: parentId ?? null,
    });
    const now = nowIso();
    await this.store.putConversation({
      ...conversation,
      title:
        role === "user" && content.trim() && !conversation.title
          ? content.trim().slice(0, 80)
          : conversation.title,
      head_id: messageId ?? conversation.head_id,
      updated_at: now,
    });
    return turn;
  }

  async memoryContext(): Promise<string> {
    const observations = (await this.listObservations()).filter(
      (observation) => observation.status === "confirmed",
    );
    const suggested = (await this.listObservations()).filter(
      (observation) => observation.status === "suggested",
    );
    const lines: string[] = [];
    let length = 0;
    const add = (line: string): void => {
      if (length + line.length > MAX_CONTEXT_CHARS) {
        return;
      }
      lines.push(line);
      length += line.length + 1;
    };
    if (observations.length) {
      add("Confirmed context:");
      for (const observation of observations) {
        add(`- [${observation.kind}] ${observation.text.slice(0, MAX_CONTEXT_TEXT)}`);
      }
    }
    if (suggested.length) {
      add("Suggested context (not yet confirmed):");
      for (const observation of suggested.slice(0, MAX_SUGGESTED_IN_CONTEXT)) {
        add(`- [${observation.kind}] ${observation.text.slice(0, MAX_CONTEXT_TEXT)}`);
      }
    }
    return lines.join("\n");
  }
}
