import { describe, expect, it, vi } from "vitest";

import { MemoryLocalStore } from "../store/memoryStore";
import { LocalMemoryService } from "./localMemoryService";

function makeStore() {
  return new MemoryLocalStore();
}

/** A thread with timestamps the wall clock cannot move. */
async function seed(
  store: MemoryLocalStore,
  id: string,
  title: string,
  updatedAt: string,
): Promise<void> {
  await store.putConversation({
    id,
    title,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: updatedAt,
    head_id: null,
  });
}

describe("LocalMemoryService observations", () => {
  it("adds and lists confirmed observations", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const obs = await memory.addObservation({
      kind: "opportunity",
      text: "Customers hate setup.",
      confidence: 0.8,
      confirmed: true,
    });
    expect(obs.status).toBe("confirmed");
    expect(obs.kind).toBe("opportunity");

    const list = await memory.listObservations();
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(obs.id);
  });

  it("excludes dismissed observations by default", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await memory.addObservation({ kind: "evidence", text: "One", confirmed: true });
    await memory.addObservation({ kind: "evidence", text: "Two", confirmed: false });
    await memory.addObservation({ kind: "evidence", text: "Three", confirmed: false });
    await memory.updateObservation((await memory.listObservations())[2].id, {
      status: "dismissed",
    });

    const suggested = await memory.listObservations();
    expect(suggested).toHaveLength(2);
    expect(suggested.map((o) => o.text)).toEqual(["One", "Two"]);
  });

  it("updates and deletes observations", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const obs = await memory.addObservation({
      kind: "evidence",
      text: "Original",
    });
    const updated = await memory.updateObservation(obs.id, {
      status: "confirmed",
      text: "Updated",
    });
    expect(updated.text).toBe("Updated");
    expect(updated.status).toBe("confirmed");

    await expect(memory.deleteObservation(obs.id)).resolves.toEqual({ ok: true });
    const remaining = await memory.listObservations();
    expect(remaining).toEqual([]);
  });

  it("attaches an observation to a subject", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const obs = await memory.addObservation({
      kind: "opportunity",
      text: "Activation is stuck.",
      subject_type: "outcome",
      subject_id: "O-12",
    });
    expect(obs.subject_type).toBe("outcome");
    expect(obs.subject_id).toBe("O-12");
  });

  it("leaves an observation unattached when no subject is given", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const obs = await memory.addObservation({ kind: "career", text: "Owns activation." });
    expect(obs.subject_type).toBeNull();
    expect(obs.subject_id).toBeNull();
  });

  it("rejects an unknown subject type and a subject without an id", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await expect(
      memory.addObservation({
        kind: "opportunity",
        text: "Activation is stuck.",
        subject_type: "planet" as never,
        subject_id: "O-12",
      }),
    ).rejects.toThrow();
    await expect(
      memory.addObservation({
        kind: "opportunity",
        text: "Activation is stuck.",
        subject_type: "outcome",
        subject_id: "  ",
      }),
    ).rejects.toThrow();
  });

  it("updates the same observation instead of duplicating it", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const first = await memory.addObservation({
      kind: "opportunity",
      text: "Activation is stuck.",
      confidence: 0.4,
      subject_type: "outcome",
      subject_id: "O-12",
    });
    const second = await memory.addObservation({
      kind: "opportunity",
      text: "Activation is stuck.",
      confidence: 0.9,
      subject_type: "outcome",
      subject_id: "O-12",
    });
    expect(second.id).toBe(first.id);
    const list = await memory.listObservations();
    expect(list).toHaveLength(1);
    expect(list[0].confidence).toBe(0.9);
  });

  it("filters observations by subject", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await memory.addObservation({
      kind: "opportunity",
      text: "Activation is stuck.",
      subject_type: "outcome",
      subject_id: "O-12",
    });
    await memory.addObservation({
      kind: "opportunity",
      text: "Retention is stuck.",
      subject_type: "outcome",
      subject_id: "O-13",
    });

    const found = await memory.listObservations(false, {
      subject_type: "outcome",
      subject_id: "O-12",
    });
    expect(found.map((item) => item.text)).toEqual(["Activation is stuck."]);
  });
});

describe("LocalMemoryService conversations", () => {
  it("creates and finds conversations", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const conv = await memory.createConversation("First");
    expect(conv.title).toBe("First");
    expect(conv.head_id).toBeNull();

    const found = await memory.getConversation(conv.id);
    expect(found?.id).toBe(conv.id);
  });

  it("renames a thread, trims the name, and refuses a blank one", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const conv = await memory.createConversation("First");

    const renamed = await memory.renameConversation(conv.id, "  Retention work  ");
    expect(renamed.title).toBe("Retention work");
    expect((await memory.getConversation(conv.id))?.title).toBe("Retention work");

    await expect(memory.renameConversation(conv.id, "   ")).rejects.toThrow(/name/i);
    expect((await memory.getConversation(conv.id))?.title).toBe("Retention work");
  });

  it("appends user and assistant turns with ids and parents", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const conv = await memory.createConversation();
    const user = await memory.appendTurn(conv.id, "user", "add job Onboard", "m-1", null);
    const assistant = await memory.appendTurn(
      conv.id,
      "assistant",
      "Job created.",
      "m-2",
      user.message_id ?? null,
    );
    expect(user.message_id).toBe("m-1");
    expect(user.parent_id).toBeNull();
    expect(assistant.message_id).toBe("m-2");
    expect(assistant.parent_id).toBe("m-1");
  });

  it("builds a conversation tree with head", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const conv = await memory.createConversation();
    await memory.appendTurn(conv.id, "user", "first", "m-1", null);
    await memory.appendTurn(conv.id, "assistant", "second", "m-2", "m-1");
    await memory.appendTurn(conv.id, "assistant", "third", "m-3", "m-1");

    const tree = await memory.conversationTree(conv.id);
    expect(tree.messages.map((m) => m.message_id)).toEqual(["m-1", "m-2", "m-3"]);
    expect(tree.head_id).toBe("m-3");
  });

  it("sets and reads the conversation head", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const conv = await memory.createConversation();
    await memory.appendTurn(conv.id, "user", "first", "m-1", null);
    await memory.appendTurn(conv.id, "assistant", "second", "m-2", "m-1");

    await memory.setConversationHead(conv.id, "m-1");
    const tree = await memory.conversationTree(conv.id);
    expect(tree.head_id).toBe("m-1");
  });

  it("latestConversation returns the most recent conversation", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-02-09T00:00:00Z"));
      const store = makeStore();
      const memory = new LocalMemoryService(store);
      const first = await memory.createConversation("First");
      await memory.appendTurn(first.id, "user", "hello", "m-1", null);
      vi.setSystemTime(new Date("2026-02-09T00:00:01Z"));
      const second = await memory.createConversation("Second");

      const latest = await memory.latestConversation();
      expect(latest.conversation?.id).toBe(second.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lists conversations by the touch that came last", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await seed(store, "c-revisited", "Quarterly review", "2026-02-09T00:00:00Z");
    await seed(store, "c-untouched", "Activation model", "2026-02-05T00:00:00Z");

    const listed = await memory.listConversations();

    expect(listed.map((item) => item.id)).toEqual(["c-revisited", "c-untouched"]);
    expect(listed[0].title).toBe("Quarterly review");
  });

  it("reports how many turns each conversation holds", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await seed(store, "c-talked", "Scored", "2026-02-09T00:00:00Z");
    await seed(store, "c-quiet", "Blank", "2026-02-05T00:00:00Z");
    await memory.appendTurn("c-talked", "user", "How do I score this?", "m-1", null);
    await memory.appendTurn("c-talked", "assistant", "By importance.", "m-2", "m-1");

    const listed = await memory.listConversations();

    expect(Object.fromEntries(listed.map((item) => [item.id, item.turn_count]))).toEqual({
      "c-talked": 2,
      "c-quiet": 0,
    });
  });

  it("caps the list at twenty threads, newest first", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    for (let index = 0; index < 25; index += 1) {
      const stamp = `2026-02-${String(index + 1).padStart(2, "0")}T00:00:00Z`;
      await seed(store, `c-${index}`, `Thread ${index}`, stamp);
    }

    const listed = await memory.listConversations();

    expect(listed).toHaveLength(20);
    // Newest first: the five oldest threads fall off the end.
    expect(listed[0].id).toBe("c-24");
    expect(listed.map((item) => item.id)).not.toContain("c-4");
  });

  it("renames a thread, trimming and capping the name", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const conv = await memory.createConversation("Old name");

    const renamed = await memory.renameConversation(conv.id, "  Retention work  ");

    expect(renamed.title).toBe("Retention work");
    expect((await memory.getConversation(conv.id))?.title).toBe("Retention work");

    // The sidecar caps a title at 200 characters; the local path matches it.
    await memory.renameConversation(conv.id, "x".repeat(250));
    expect((await memory.getConversation(conv.id))?.title).toHaveLength(200);
  });

  it("refuses an empty rename and reports an unknown thread", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const conv = await memory.createConversation("Keep me");

    await expect(memory.renameConversation(conv.id, "   ")).rejects.toMatchObject({
      studioError: { code: "validation" },
    });
    expect((await memory.getConversation(conv.id))?.title).toBe("Keep me");

    await expect(memory.renameConversation("missing", "New")).rejects.toMatchObject({
      studioError: { code: "not_found" },
    });
  });

  it("deletes a thread and its turns, and reports an unknown one", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const kept = await memory.createConversation("Keep me");
    const doomed = await memory.createConversation("Delete me");
    await memory.appendTurn(doomed.id, "user", "hello", "m-1", null);
    await memory.appendTurn(doomed.id, "assistant", "hi", "m-2", "m-1");

    await expect(memory.deleteConversation(doomed.id)).resolves.toEqual({ ok: true });

    expect(await memory.getConversation(doomed.id)).toBeUndefined();
    expect((await memory.listConversations()).map((item) => item.id)).toEqual([kept.id]);
    await expect(memory.conversationTree(doomed.id)).rejects.toThrow(/not found/i);
    // The kept thread is untouched: deleting one thread is not clearing the store.
    expect(await memory.getConversation(kept.id)).toBeDefined();

    await expect(memory.deleteConversation("missing")).rejects.toMatchObject({
      studioError: { code: "not_found" },
    });
  });

  it("clearMemory removes the conversation rows themselves, not just their turns", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    const conv = await memory.createConversation("First message title");
    await store.setPreference("active_conversation_id", conv.id);
    await memory.appendTurn(conv.id, "user", "hello", "m-1", null);
    await memory.addObservation({ kind: "evidence", text: "One", confirmed: true });

    await memory.clearMemory();

    expect(await memory.listConversations()).toEqual([]);
    expect(await memory.listObservations()).toEqual([]);
    expect(await store.getConversation(conv.id)).toBeUndefined();
    expect(await store.getPreference("active_conversation_id")).toBeNull();
  });
});

describe("LocalMemoryService feedback", () => {
  it("keeps one verdict per reply, replacing an earlier one", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await seed(store, "c-1", "Thread", "2026-01-02T00:00:00Z");

    await memory.recordFeedback({
      conversation_id: "c-1",
      message_id: "m-2",
      type: "positive",
    });
    const replaced = await memory.recordFeedback({
      conversation_id: "c-1",
      message_id: "m-2",
      type: "negative",
    });

    const stored = await memory.listFeedback("c-1");
    expect(stored).toHaveLength(1);
    expect(stored[0]!.id).toBe(replaced.id);
    expect(stored[0]!.type).toBe("negative");
  });

  it("refuses a verdict for a conversation that is not there", async () => {
    const memory = new LocalMemoryService(makeStore());
    await expect(
      memory.recordFeedback({ conversation_id: "nope", message_id: "m-1", type: "positive" }),
    ).rejects.toThrow(/not found/i);
  });

  it("counts the current month from stored rows only", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await seed(store, "c-1", "Thread", "2026-01-02T00:00:00Z");

    await memory.recordFeedback({
      conversation_id: "c-1",
      message_id: "m-1",
      type: "positive",
    });
    const summary = await memory.feedbackSummary();
    expect(summary).toEqual({ positive: 1, negative: 0 });

    const empty = await memory.feedbackSummary("2999-01-01T00:00:00.000Z");
    expect(empty).toEqual({ positive: 0, negative: 0 });
  });

  it("keeps one row when two first verdicts arrive together", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await seed(store, "c-1", "Thread", "2026-01-02T00:00:00Z");

    await Promise.all([
      memory.recordFeedback({ conversation_id: "c-1", message_id: "m-1", type: "positive" }),
      memory.recordFeedback({ conversation_id: "c-1", message_id: "m-1", type: "negative" }),
    ]);

    expect(await memory.listFeedback("c-1")).toHaveLength(1);
  });

  it("deletes a thread's verdicts with the thread, leaving other threads' verdicts", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await seed(store, "c-1", "Thread", "2026-01-02T00:00:00Z");
    await seed(store, "c-2", "Other", "2026-01-03T00:00:00Z");
    await memory.recordFeedback({
      conversation_id: "c-1",
      message_id: "m-1",
      type: "positive",
    });
    await memory.recordFeedback({
      conversation_id: "c-2",
      message_id: "m-2",
      type: "negative",
    });

    await memory.deleteConversation("c-1");

    expect(await memory.listFeedback("c-1")).toEqual([]);
    expect((await memory.listFeedback("c-2")).map((entry) => entry.message_id)).toEqual(["m-2"]);
  });

  it("clears the ratings when memory is cleared", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await seed(store, "c-1", "Thread", "2026-01-02T00:00:00Z");
    await memory.recordFeedback({
      conversation_id: "c-1",
      message_id: "m-1",
      type: "positive",
    });

    await memory.clearMemory();

    expect(await memory.listFeedback()).toEqual([]);
  });

  it("caps a stored comment", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await seed(store, "c-1", "Thread", "2026-01-02T00:00:00Z");

    const stored = await memory.recordFeedback({
      conversation_id: "c-1",
      message_id: "m-1",
      type: "negative",
      comment: "x".repeat(900),
    });
    expect(stored.comment).toHaveLength(500);
  });

  it("normalizes Python +00:00 microseconds and browser Z milliseconds when sorting and summarizing", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await seed(store, "c-1", "Thread", "2026-12-01T00:00:00Z");

    await store.putFeedback({
      id: "f-browser",
      conversation_id: "c-1",
      message_id: "m-browser",
      type: "positive",
      comment: null,
      created_at: "2026-12-02T12:00:00.123Z",
    });
    await store.putFeedback({
      id: "f-python",
      conversation_id: "c-1",
      message_id: "m-python",
      type: "negative",
      comment: null,
      created_at: "2026-12-02T12:00:00.123500+00:00",
    });
    await store.putFeedback({
      id: "f-boundary",
      conversation_id: "c-1",
      message_id: "m-boundary",
      type: "positive",
      comment: null,
      created_at: "2026-12-01T00:00:00.000001+00:00",
    });

    const listed = await memory.listFeedback("c-1");
    expect(listed.map((row) => row.message_id)).toEqual(["m-python", "m-browser", "m-boundary"]);

    const summary = await memory.feedbackSummary("2026-12-01T00:00:00.000Z");
    expect(summary).toEqual({ positive: 2, negative: 1 });
  });

  it("refuses a late rating if the conversation is deleted before upsert commits", async () => {
    const store = makeStore();
    const memory = new LocalMemoryService(store);
    await seed(store, "c-1", "Thread", "2026-01-02T00:00:00Z");

    const originalUpsert = store.upsertFeedback.bind(store);
    vi.spyOn(store, "upsertFeedback").mockImplementationOnce(async (entry, options) => {
      await store.deleteConversation("c-1");
      return originalUpsert(entry, options);
    });

    await expect(
      memory.recordFeedback({ conversation_id: "c-1", message_id: "m-1", type: "positive" }),
    ).rejects.toThrow(/not found/i);
    expect(await memory.listFeedback()).toEqual([]);
  });
});
