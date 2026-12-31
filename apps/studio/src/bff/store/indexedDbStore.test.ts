import { afterEach, describe, expect, it, vi } from "vitest";

import "fake-indexeddb/auto";
import { openDB } from "idb";

import { StorageFullError } from "../errors";
import { IndexedDbLocalStore } from "./indexedDbStore";
import {
  BACKFILL_IDENTITY,
  DB_NAME,
  DB_VERSION,
  IDENTITY_BACKFILL_KEY,
  IDENTITY_STORES,
  migrationSteps,
  type StudioDb,
} from "./migrations";
import { MemoryLocalStore } from "./memoryStore";
import type { LocalStore, StoredJob, StoredOutcome, StoredStep, StoredTurn } from "./types";

async function makeStore() {
  const store = await IndexedDbLocalStore.open();
  return store;
}

async function clearDb() {
  if (typeof indexedDB !== "undefined") {
    await indexedDB.deleteDatabase(DB_NAME);
  }
}

/** Every store and index the v2 schema declares, read from a live connection. */
async function schemaOf(name: string, version: number) {
  const db = await openDB(name, version);
  const stores = Array.from(db.objectStoreNames).sort();
  const shape = await Promise.all(
    stores.map(async (store) => {
      const tx = db.transaction(store, "readonly");
      const objectStore = tx.objectStore(store);
      return {
        store,
        keyPath: objectStore.keyPath,
        autoIncrement: objectStore.autoIncrement,
        indexes: Array.from(objectStore.indexNames).sort(),
      };
    }),
  );
  db.close();
  return shape;
}

afterEach(async () => {
  await clearDb();
});

describe("IndexedDbLocalStore", () => {
  it("persists jobs across store instances", async () => {
    const store = await makeStore();
    await store.putJob({
      id: "j-1",
      name: "Job",
      description: "d",
      seq: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    store.close();

    const next = await makeStore();
    const jobs = await next.listJobs();
    expect(jobs).toHaveLength(1);
    expect(jobs[0].name).toBe("Job");
    next.close();
  });

  it("persists session preferences across store instances", async () => {
    const first = await makeStore();
    await first.setPreference("active_conversation_id", "c-1");
    first.close();

    const next = await makeStore();
    expect(await next.getPreference("active_conversation_id")).toBe("c-1");
    await next.setPreference("active_conversation_id", null);
    expect(await next.getPreference("active_conversation_id")).toBeNull();
    next.close();
  });

  it("orders jobs by seq", async () => {
    const store = await makeStore();
    await store.putJob({
      id: "j-2",
      name: "B",
      description: "",
      seq: 2,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    await store.putJob({
      id: "j-1",
      name: "A",
      description: "",
      seq: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });

    const jobs = await store.listJobs();
    expect(jobs.map((j) => j.name)).toEqual(["A", "B"]);
    store.close();
  });

  it("supports conversations, turns, and head", async () => {
    const store = await makeStore();
    await store.putConversation({
      id: "c-1",
      title: "Chat",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      head_id: null,
    });
    await store.appendTurn({
      conversation_id: "c-1",
      role: "user",
      content: "hi",
      created_at: "2026-01-01T00:00:00Z",
      message_id: "m-1",
      parent_id: null,
    });
    await store.appendTurn({
      conversation_id: "c-1",
      role: "assistant",
      content: "hello",
      created_at: "2026-01-01T00:00:00Z",
      message_id: "m-2",
      parent_id: "m-1",
    });

    const tree = await store.conversationTree("c-1");
    expect(tree.messages.map((m) => m.message_id)).toEqual(["m-1", "m-2"]);
    expect(tree.head_id).toBe("m-2");

    await store.setConversationHead("c-1", "m-1");
    const again = await store.conversationTree("c-1");
    expect(again.head_id).toBe("m-1");

    // A name is not a branch: the visible turn survives the rename.
    const renamed = await store.renameConversation("c-1", "Activation model");
    expect(renamed.title).toBe("Activation model");
    expect(renamed.head_id).toBe("m-1");
    expect((await store.getConversation("c-1"))?.title).toBe("Activation model");
    await expect(store.renameConversation("c-1", "  ")).rejects.toThrow(/name/i);
    store.close();
  });

  it("renames a conversation without touching its turns or head", async () => {
    const store = await makeStore();
    await store.putConversation({
      id: "c-1",
      title: "Chat",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      head_id: "m-1",
    });
    await store.appendTurn({
      conversation_id: "c-1",
      role: "user",
      content: "hi",
      created_at: "2026-01-01T00:00:00Z",
      message_id: "m-1",
      parent_id: null,
    });

    const renamed = await store.renameConversation("c-1", "Renamed");

    expect(renamed.title).toBe("Renamed");
    expect((await store.getConversation("c-1"))?.title).toBe("Renamed");
    // The rename moves the thread's time and nothing else.
    expect((await store.getConversation("c-1"))?.head_id).toBe("m-1");
    expect(await store.listTurns("c-1")).toHaveLength(1);
    await expect(store.renameConversation("missing", "X")).rejects.toThrow(/not found/i);
    store.close();
  });

  it("round-trips outbox records and reclaims a stale drain lease", async () => {
    const store = await makeStore();
    await store.enqueueOutbox({
      id: "rec-1",
      kind: "create",
      entity: "job",
      local_id: "local-1",
      server_id: null,
      payload: { name: "Job" },
      depends_on: [],
      state: "pending",
      attempts: 0,
      last_error: null,
      created_at: "2026-01-01T00:00:00Z",
      acknowledged_at: null,
    });
    const queued = await store.listOutbox();
    expect(queued).toHaveLength(1);
    expect(queued[0].payload).toEqual({ name: "Job" });

    // First holder claims the lease; a second tab is turned away.
    expect(await store.claimDrainLease("a", 1_000, 500)).toBeNull();
    expect(await store.claimDrainLease("b", 1_100, 500)).toEqual({
      holder: "a",
      expires_at: 1_500,
    });
    // Past expiry the lease is stale and reclaimable.
    expect(await store.claimDrainLease("b", 1_600, 500)).toBeNull();
    expect(await store.getDrainLease()).toEqual({ holder: "b", expires_at: 2_100 });
    store.close();
  });

  it("keeps receipts across store instances and drops them with the workspace", async () => {
    const first = await makeStore();
    await first.putReceipt({
      recordId: "o-1",
      kind: "outcome",
      state: "saved",
      attempts: 0,
      error: null,
      at: "2026-01-01T00:00:00Z",
      seq: 1,
    });
    first.close();

    const second = await makeStore();
    expect(await second.listReceipts()).toHaveLength(1);
    await second.restore(await second.snapshot());
    expect(await second.listReceipts()).toEqual([]);
    second.close();
  });

  it("snapshots and restores the whole workspace across store instances", async () => {
    const first = await makeStore();
    await first.setPreference("active_conversation_id", "c-1");
    await first.putJob({
      id: "j-1",
      name: "Job A",
      description: "",
      seq: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    await first.putOutcome({
      id: "o-1",
      job_id: "j-1",
      statement: "Outcome",
      importance: 8,
      satisfaction: 3,
      opportunity_score: 13,
      step_id: null,
      seq: 2,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    await first.putConversation({
      id: "c-1",
      title: "Chat",
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
      head_id: null,
    });
    await first.putScoreSnapshot({
      id: "s-1",
      outcome_id: "o-1",
      at: "2026-01-01T00:00:00Z",
      importance: 8,
      satisfaction: 3,
      opportunity_score: 13,
      importance_n: null,
      satisfaction_n: null,
      note: null,
      score_method: "estimate",
    });
    await first.putSignal({
      id: "sig-1",
      kind: "job_added",
      title: 'Job added: "Job A"',
      detail: null,
      subject_kind: "job",
      subject_id: "j-1",
      severity: "info",
      created_at: "2026-01-01T00:00:00Z",
      read_at: null,
      dismissed_at: null,
      suppressed: false,
      fingerprint: "job_added|job|j-1|j-1",
      seq: 5,
    });
    await first.putAlternative({
      id: "alt-1",
      job_id: "j-1",
      name: "Manual spreadsheet",
      kind: "manual",
      notes: "Rebuilt weekly",
      source_kind: "customer",
      workspace_id: "local",
      created_by: "local",
      updated_by: "local",
      seq: 3,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    await first.putAlternativeLink({
      outcome_id: "o-1",
      alternative_id: "alt-1",
      adequacy: 4,
      usage_n: 3,
      note: "Error prone",
      workspace_id: "local",
      created_by: "local",
      updated_by: "local",
      seq: 4,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    await first.appendTurn({
      conversation_id: "c-1",
      role: "user",
      content: "hi",
      created_at: "2026-01-01T00:00:00Z",
      message_id: "m-1",
      parent_id: null,
    });
    await first.putFeedback({
      id: "f-1",
      conversation_id: "c-1",
      message_id: "m-1",
      type: "positive",
      comment: null,
      created_at: "2026-01-01T00:00:00Z",
    });
    const snapshot = await first.snapshot();
    first.close();

    const second = await makeStore();
    await second.restore(snapshot);
    expect(await second.getPreference("active_conversation_id")).toBe("c-1");
    const jobs = await second.listJobs();
    expect(jobs.map((j) => j.name)).toEqual(["Job A"]);
    const outcomes = await second.listOutcomes();
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].opportunity_score).toBe(13);
    const conversations = await second.listConversations();
    expect(conversations).toHaveLength(1);
    const tree = await second.conversationTree("c-1");
    expect(tree.messages.map((m) => m.message_id)).toEqual(["m-1"]);
    const history = await second.listScoreSnapshots("o-1");
    expect(history.map((snapshot) => snapshot.id)).toEqual(["s-1"]);
    // A restore clears the store first, so the rating has to travel in the
    // snapshot or the round trip would delete it.
    expect((await second.listFeedback()).map((entry) => entry.id)).toEqual(["f-1"]);
    const signals = await second.listSignals();
    expect(signals.map((signal) => signal.id)).toEqual(["sig-1"]);
    const alternatives = await second.listAlternatives("j-1");
    expect(alternatives.map((alternative) => alternative.name)).toEqual(["Manual spreadsheet"]);
    const links = await second.listAlternativeLinks("o-1");
    expect(links.map((link) => [link.alternative_id, link.adequacy])).toEqual([["alt-1", 4]]);
    second.close();
  });

  it("replaces prior signals on restore and clears them when a snapshot omits signals", async () => {
    const store = await makeStore();
    await store.putSignal({
      id: "sig-old",
      kind: "job_added",
      title: "Old signal",
      detail: null,
      subject_kind: "job",
      subject_id: "j-old",
      severity: "info",
      created_at: "2026-01-01T00:00:00Z",
      read_at: null,
      dismissed_at: null,
      suppressed: false,
      fingerprint: "old",
      seq: 1,
    });

    await store.restore({
      version: 1,
      jobs: [],
      steps: [],
      outcomes: [],
      evidence: [],
      observations: [],
      conversations: [],
      turns: [],
      signals: [
        {
          id: "sig-new",
          kind: "job_added",
          title: "New signal",
          detail: null,
          subject_kind: "job",
          subject_id: "j-new",
          severity: "info",
          created_at: "2026-01-02T00:00:00Z",
          read_at: null,
          dismissed_at: null,
          suppressed: false,
          fingerprint: "new",
          seq: 2,
        },
      ],
    });
    expect((await store.listSignals()).map((s) => s.id)).toEqual(["sig-new"]);
    expect(await store.getSignal("sig-old")).toBeUndefined();

    // Importing an older snapshot without `signals` must clear prior signals rather than retaining them.
    await store.restore({
      version: 1,
      jobs: [],
      steps: [],
      outcomes: [],
      evidence: [],
      observations: [],
      conversations: [],
      turns: [],
    });
    expect(await store.listSignals()).toEqual([]);
    store.close();
  });

  it("rejects unclonable signals on restore without wiping existing rows", async () => {
    const store = await makeStore();
    await store.putSignal({
      id: "sig-keep",
      kind: "job_added",
      title: "Keep me",
      detail: null,
      subject_kind: "job",
      subject_id: "j-1",
      severity: "info",
      created_at: "2026-01-01T00:00:00Z",
      read_at: null,
      dismissed_at: null,
      suppressed: false,
      fingerprint: "keep",
      seq: 1,
    });

    const base = await store.snapshot();
    await expect(
      store.restore({
        ...base,
        signals: [{ ...base.signals![0], fn: () => 1 }],
      } as never),
    ).rejects.toThrow();

    expect((await store.listSignals()).map((s) => s.id)).toEqual(["sig-keep"]);
    store.close();
  });

  it("lists signals newest-first excluding dismissed and stamps read/dismissed atomically", async () => {
    const store = await makeStore();
    await store.putSignal({
      id: "sig-1",
      kind: "job_added",
      title: "First",
      detail: null,
      subject_kind: "job",
      subject_id: "j-1",
      severity: "info",
      created_at: "2026-01-01T00:00:00Z",
      read_at: null,
      dismissed_at: null,
      suppressed: false,
      fingerprint: "fp-1",
      seq: 1,
    });
    await store.putSignal({
      id: "sig-2",
      kind: "job_added",
      title: "Second",
      detail: null,
      subject_kind: "job",
      subject_id: "j-2",
      severity: "info",
      created_at: "2026-01-02T00:00:00Z",
      read_at: null,
      dismissed_at: null,
      suppressed: false,
      fingerprint: "fp-2",
      seq: 2,
    });

    expect((await store.listSignals({ limit: 1 })).map((s) => s.id)).toEqual(["sig-2"]);

    const dismissed = await store.stampSignal("sig-2", "dismissed_at", "2026-01-03T00:00:00Z");
    expect(dismissed?.dismissed_at).toBe("2026-01-03T00:00:00Z");
    expect(dismissed?.read_at).toBe("2026-01-03T00:00:00Z");

    // A concurrent/later read stamp must not erase the earlier dismissal.
    const afterRead = await store.stampSignal("sig-2", "read_at", "2026-01-04T00:00:00Z");
    expect(afterRead?.dismissed_at).toBe("2026-01-03T00:00:00Z");
    expect(afterRead?.read_at).toBe("2026-01-03T00:00:00Z");

    expect((await store.listSignals()).map((s) => s.id)).toEqual(["sig-1"]);
    expect((await store.listSignals({ includeDismissed: true })).map((s) => s.id)).toEqual([
      "sig-2",
      "sig-1",
    ]);
    store.close();
  });

  it("keeps the stored work when a restore is refused partway through the refill", async () => {
    const store = await makeStore();
    await store.putJob({
      id: "j-keep",
      name: "Job A",
      description: "",
      seq: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });

    //: The clears and the refill share one transaction, so a refused write
    //: aborts both: the clears roll back instead of leaving an empty workspace.
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(function (this: IDBObjectStore) {
        this.transaction.abort();
        throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
      });
    const incoming = {
      version: 1,
      jobs: [
        {
          id: "j-new",
          name: "Job B",
          description: "",
          seq: 1,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
      steps: [],
      outcomes: [],
      evidence: [],
      observations: [],
      conversations: [],
      turns: [],
    };

    await expect(store.restore(incoming)).rejects.toBeInstanceOf(StorageFullError);
    put.mockRestore();
    //: restore waits for the abort transaction to settle before it rejects, so
    //: the read below sees the rolled-back rows without a timer to guess at it.
    const jobs = await store.listJobs();
    expect(jobs.map((job) => job.id)).toEqual(["j-keep"]);
    store.close();
  });

  it("rejects a malformed snapshot on restore and keeps existing rows", async () => {
    const store = await makeStore();
    await store.putJob({
      id: "keep-1",
      name: "Keep me",
      description: "",
      seq: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });

    await expect(store.restore({ version: 1 } as never)).rejects.toThrow(/snapshot/i);

    const jobs = await store.listJobs();
    expect(jobs.map((j) => j.id)).toEqual(["keep-1"]);
    store.close();
  });

  it("restore is atomic when a later record is invalid", async () => {
    const store = await makeStore();
    await store.putJob({
      id: "keep-1",
      name: "Keep me",
      description: "",
      seq: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    const bad = {
      ...(await store.snapshot()),
      outcomes: [{ statement: "no id here" }],
    } as never;

    await expect(store.restore(bad)).rejects.toThrow(/snapshot/i);

    const jobs = await store.listJobs();
    expect(jobs.map((j) => j.id)).toEqual(["keep-1"]);
    store.close();
  });

  it("restore rolls back when a record cannot be stored", async () => {
    const store = await makeStore();
    await store.putJob({
      id: "keep-1",
      name: "Keep me",
      description: "",
      seq: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    // A function survives the shape validator, but IndexedDB cannot clone it,
    // so the restore must refuse the snapshot before any clear runs.
    const unclonable = {
      ...(await store.snapshot()),
      jobs: [{ id: "new-1", name: "New", description: "", seq: 2, fn: () => 1 }],
    } as never;

    await expect(store.restore(unclonable)).rejects.toThrow();

    const jobs = await store.listJobs();
    expect(jobs.map((j) => j.id)).toEqual(["keep-1"]);
    store.close();
  });

  it("aborts a restore when put throws synchronously without aborting itself", async () => {
    const store = await makeStore();
    await store.putJob({
      id: "keep-1",
      name: "Keep me",
      description: "",
      seq: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    await store.setPreference("active_conversation_id", "c-keep");
    const incoming = {
      ...(await store.snapshot()),
      jobs: [
        {
          id: "new-1",
          name: "New",
          description: "",
          seq: 2,
          created_at: "2026-01-01T00:00:00Z",
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
    };
    const put = vi
      .spyOn(IDBObjectStore.prototype, "put")
      .mockImplementation(function (this: IDBObjectStore) {
        throw new DOMException("synchronous put failure", "DataCloneError");
      });
    try {
      await expect(store.restore(incoming)).rejects.toThrow(/synchronous put failure/);
    } finally {
      put.mockRestore();
    }

    expect((await store.listJobs()).map((j) => j.id)).toEqual(["keep-1"]);
    expect(await store.getPreference("active_conversation_id")).toBe("c-keep");
    store.close();
  });

  it("restores an older snapshot that omitted evidence", async () => {
    const store = await makeStore();
    await store.putJob({
      id: "keep-1",
      name: "Keep me",
      description: "",
      seq: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    const snapshot = await store.snapshot();
    delete snapshot.evidence;
    delete snapshot.alternatives;
    delete snapshot.alternative_links;

    await store.restore(snapshot);

    expect((await store.listJobs()).map((j) => j.id)).toEqual(["keep-1"]);
    expect(await store.listEvidence()).toEqual([]);
    expect(await store.listAlternatives()).toEqual([]);
    expect(await store.listAlternativeLinks()).toEqual([]);
    store.close();
  });

  it("rejects malformed or unclonable alternatives and alternative_links without wiping rows", async () => {
    const store = await makeStore();
    await store.putJob({
      id: "keep-1",
      name: "Keep me",
      description: "",
      seq: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    await store.putAlternative({
      id: "alt-keep",
      job_id: "keep-1",
      name: "Existing alternative",
      kind: "manual",
      notes: null,
      source_kind: "customer",
      seq: 2,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    await store.putAlternativeLink({
      outcome_id: "o-keep",
      alternative_id: "alt-keep",
      adequacy: 4,
      usage_n: null,
      note: null,
      seq: 3,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });

    const base = await store.snapshot();
    await expect(
      store.restore({
        ...base,
        alternative_links: [{ outcome_id: "o-1", adequacy: 3, seq: 1 }],
      } as never),
    ).rejects.toThrow(/alternative_links/);

    await expect(
      store.restore({
        ...base,
        alternatives: [{ ...base.alternatives![0], fn: () => 1 }],
      } as never),
    ).rejects.toThrow();

    expect((await store.listJobs()).map((j) => j.id)).toEqual(["keep-1"]);
    expect((await store.listAlternatives()).map((a) => a.id)).toEqual(["alt-keep"]);
    expect((await store.listAlternativeLinks()).map((l) => l.alternative_id)).toEqual(["alt-keep"]);
    store.close();
  });

  it("lists turns with numeric IndexedDB ids in the memory store", async () => {
    const store = new MemoryLocalStore();
    await store.restore({
      version: 1,
      jobs: [],
      steps: [],
      outcomes: [],
      evidence: [],
      observations: [],
      conversations: [conversation("c-1", "2026-01-01T00:00:00Z")],
      turns: [
        {
          id: 2,
          conversation_id: "c-1",
          role: "user",
          content: "two",
          created_at: "2026-01-01T00:00:00Z",
          message_id: "m-2",
          parent_id: null,
        },
        {
          id: 10,
          conversation_id: "c-1",
          role: "user",
          content: "ten",
          created_at: "2026-01-01T00:00:01Z",
          message_id: "m-10",
          parent_id: null,
        },
      ],
    } as never);

    const turns = await store.listTurns("c-1");
    expect(turns.map((turn) => turn.id)).toEqual([2, 10]);
  });

  it("migrates a seeded v1 database to the current version with every row and the schema intact", async () => {
    await seedV1();

    const before = await rowsOf(DB_NAME, 1);
    expect(Object.keys(before)).toHaveLength(7);
    const store = await makeStore();
    const after = await rowsOf(DB_NAME, DB_VERSION);

    // Every row in all seven v1 stores survives the upgrade; the identity seam
    // (#1294) adds a workspace and an author to each one.
    for (const name of Object.keys(before)) {
      if (name === "meta") {
        // The backfill records the stores it stamped in `meta` (#1294), so the
        // sequence counter is joined by exactly one marker row.
        expect(after.meta, "rows in meta").toEqual(
          expect.arrayContaining([
            ...(before.meta as unknown[]),
            {
              key: IDENTITY_BACKFILL_KEY,
              value: { version: DB_VERSION, stores: [...IDENTITY_STORES] },
            },
          ]),
        );
        expect(after.meta, "rows in meta").toHaveLength(before.meta.length + 1);
        continue;
      }
      const owned = (IDENTITY_STORES as readonly string[]).includes(name);
      const expected = (before[name] as Record<string, unknown>[]).map((row) =>
        owned ? { ...BACKFILL_IDENTITY, ...row } : row,
      );
      expect(after[name], `rows in ${name}`).toEqual(expected);
    }
    // The later stores are added, and they start empty.
    expect(after.outbox).toEqual([]);
    expect(after.evidence).toEqual([]);
    expect(after.receipts).toEqual([]);
    expect(after.interview_drafts).toEqual([]);
    expect(after.score_snapshots).toEqual([]);
    expect(after.signals).toEqual([]);
    store.close();

    // The migrated schema equals a fresh database: same stores, key paths,
    // auto-increment flags, and index names.
    const migrated = await schemaOf(DB_NAME, DB_VERSION);
    await clearDb();
    const fresh = await makeStore();
    fresh.close();
    expect(migrated).toEqual(await schemaOf(DB_NAME, DB_VERSION));
    expect(migrated).toEqual(expectedSchema());
  });

  it("upgrades a v7 database to v8 and keeps alternatives while adding feedback", async () => {
    const legacy = await openDB<StudioDb>(DB_NAME, 7, {
      upgrade(database, oldVersion, newVersion) {
        for (const step of migrationSteps(oldVersion, newVersion ?? 7)) {
          step(database);
        }
      },
    });
    await legacy.put("alternatives", {
      id: "alt-1",
      job_id: "j-1",
      name: "Manual spreadsheet",
      kind: "manual",
      notes: null,
      source_kind: "customer",
      workspace_id: "local",
      created_by: "local",
      updated_by: "local",
      seq: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    await legacy.put("alternative_links", {
      outcome_id: "o-1",
      alternative_id: "alt-1",
      adequacy: 4,
      usage_n: null,
      note: null,
      workspace_id: "local",
      created_by: "local",
      updated_by: "local",
      seq: 2,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-01T00:00:00Z",
    });
    legacy.close();

    const store = await makeStore();
    expect((await store.listAlternatives("j-1")).map((row) => row.id)).toEqual(["alt-1"]);
    expect((await store.listAlternativeLinks("o-1")).map((row) => row.alternative_id)).toEqual([
      "alt-1",
    ]);
    await store.putFeedback({
      id: "f-1",
      conversation_id: "c-1",
      message_id: "m-1",
      type: "positive",
      comment: null,
      created_at: "2026-01-01T00:00:00Z",
    });
    expect((await store.listFeedback()).map((row) => row.id)).toEqual(["f-1"]);
    store.close();
  });

  it("closes the old connection and flags a reload when another tab upgrades", async () => {
    const first = await makeStore();
    await first.putJob(job("j-1", "Kept"));

    let reloaded = false;
    first.onVersionChange(() => {
      reloaded = true;
    });

    // A second connection upgrades past this one. Without a versionchange
    // handler the first connection blocks the upgrade and this promise hangs.
    const upgraded = await openDB(DB_NAME, DB_VERSION + 1);
    expect(reloaded).toBe(true);
    expect(first.needsReload).toBe(true);
    // The old connection closed, so the upgrade finished rather than blocking.
    expect(upgraded.version).toBe(DB_VERSION + 1);

    // The rows are still there for the reloaded page to read.
    const jobs = await upgraded.getAll("jobs");
    expect(jobs.map((row) => row.name)).toEqual(["Kept"]);
    upgraded.close();
  });

  it("round-trips an interview draft, newest first, scoped to its job", async () => {
    const store = await makeStore();
    await store.putInterviewDraft({
      id: "draft-old",
      jobId: "j-1",
      answers: { job: "A job", importance: 8 },
      index: 1,
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    await store.putInterviewDraft({
      id: "draft-new",
      jobId: "j-1",
      answers: { job: "A job", importance: 9 },
      index: 2,
      updatedAt: "2026-01-02T00:00:00.000Z",
    });
    await store.putInterviewDraft({
      id: "draft-other",
      jobId: "j-2",
      answers: { job: "Another job" },
      index: 0,
      updatedAt: "2026-01-03T00:00:00.000Z",
    });

    const forJob = await store.listInterviewDrafts("j-1");
    expect(forJob.map((draft) => draft.id)).toEqual(["draft-new", "draft-old"]);
    expect(forJob[0].answers).toEqual({ job: "A job", importance: 9 });
    expect((await store.getInterviewDraft("draft-new"))?.index).toBe(2);

    await store.deleteInterviewDraft("draft-new");
    expect(await store.getInterviewDraft("draft-new")).toBeUndefined();
    store.close();
  });

  it("never needs a reload in the memory-only fallback", () => {
    const store: LocalStore = new MemoryLocalStore();
    expect(store.needsReload).toBe(false);
    expect(store.onVersionChange(() => undefined)).toBeTypeOf("function");
  });
  it("counts the turns a conversation holds", async () => {
    const store = await makeStore();
    await store.putConversation(conversation("c-1", "2026-01-01T00:00:00Z"));
    await store.appendTurn(turn("c-1", "m-1"));
    await store.appendTurn(turn("c-1", "m-2"));

    expect(await store.countTurns("c-1")).toBe(2);
    expect(await store.countTurns("c-none")).toBe(0);
    store.close();
  });

  it("deletes a conversation and its turns together", async () => {
    const store = await makeStore();
    await store.putConversation(conversation("c-1", "2026-01-01T00:00:00Z"));
    await store.putConversation(conversation("c-2", "2026-01-02T00:00:00Z"));
    await store.appendTurn(turn("c-1", "m-1"));
    await store.appendTurn(turn("c-1", "m-2"));
    await store.appendTurn(turn("c-2", "m-3"));
    await store.putFeedback({
      id: "f-1",
      conversation_id: "c-1",
      message_id: "m-2",
      type: "positive",
      comment: null,
      created_at: "2026-01-01T00:00:00Z",
    });
    await store.putFeedback({
      id: "f-2",
      conversation_id: "c-2",
      message_id: "m-3",
      type: "negative",
      comment: null,
      created_at: "2026-01-02T00:00:00Z",
    });

    await store.deleteConversation("c-1");

    expect(await store.getConversation("c-1")).toBeUndefined();
    expect(await store.countTurns("c-1")).toBe(0);
    // The other thread keeps its row, its turn and its rating.
    expect(await store.getConversation("c-2")).toBeDefined();
    expect(await store.countTurns("c-2")).toBe(1);
    expect((await store.listFeedback()).map((entry) => entry.id)).toEqual(["f-2"]);
    store.close();
  });

  it("orders conversations the same way the in-memory store does", async () => {
    const rows = [
      conversation("c-middle", "2026-02-05T00:00:00Z"),
      conversation("c-last", "2026-02-09T00:00:00Z"),
      conversation("c-first", "2026-01-01T00:00:00Z"),
    ];
    const indexed = await makeStore();
    const inMemory = new MemoryLocalStore();
    for (const row of rows) {
      await indexed.putConversation(row);
      await inMemory.putConversation(row);
    }

    expect(await indexed.listConversations()).toEqual(await inMemory.listConversations());
    expect((await indexed.listConversations()).map((row) => row.id)).toEqual([
      "c-last",
      "c-middle",
      "c-first",
    ]);
    indexed.close();
  });

  it("upserts feedback atomically by message_id and refuses deleted conversations", async () => {
    const store = await makeStore();
    await store.putConversation(conversation("c-1", "2026-01-01T00:00:00Z"));
    await store.putFeedback({
      id: "legacy-id",
      conversation_id: "c-1",
      message_id: "m-1",
      type: "positive",
      comment: null,
      created_at: "2026-01-01T00:00:00Z",
    });

    const updated = await store.upsertFeedback(
      {
        id: "feedback-m-1",
        conversation_id: "c-1",
        message_id: "m-1",
        type: "negative",
        comment: "replaced",
        created_at: "2026-01-02T00:00:00Z",
      },
      { requireConversation: true },
    );
    expect(updated?.id).toBe("legacy-id");
    expect(updated?.type).toBe("negative");
    expect(await store.listFeedback()).toHaveLength(1);

    await store.deleteConversation("c-1");
    const orphaned = await store.upsertFeedback(
      {
        id: "feedback-m-2",
        conversation_id: "c-1",
        message_id: "m-2",
        type: "positive",
        comment: null,
        created_at: "2026-01-03T00:00:00Z",
      },
      { requireConversation: true },
    );
    expect(orphaned).toBeNull();
    expect(await store.listFeedback()).toEqual([]);
    store.close();
  });

  it("routes feedback mutations through StorageWriteGuard in both IndexedDbLocalStore and MemoryLocalStore", async () => {
    const quotaError = new DOMException("Quota exceeded", "QuotaExceededError");
    const idbStore = await makeStore();
    const idbDb = (idbStore as unknown as { db: { put: (...args: unknown[]) => Promise<unknown> } }).db;
    vi.spyOn(idbDb, "put").mockRejectedValueOnce(quotaError);

    await expect(
      idbStore.putFeedback({
        id: "f-1",
        conversation_id: "c-1",
        message_id: "m-1",
        type: "positive",
        comment: null,
        created_at: "2026-01-01T00:00:00Z",
      }),
    ).rejects.toBeInstanceOf(StorageFullError);
    expect(idbStore.storageFull).toBe(true);
    await expect(idbStore.deleteFeedback("f-1")).rejects.toBeInstanceOf(StorageFullError);
    idbStore.close();

    const memStore = new MemoryLocalStore();
    const memMap = (memStore as unknown as { feedback: { set: (...args: unknown[]) => unknown } }).feedback;
    vi.spyOn(memMap, "set").mockImplementationOnce(() => {
      throw quotaError;
    });
    await expect(
      memStore.putFeedback({
        id: "f-1",
        conversation_id: "c-1",
        message_id: "m-1",
        type: "positive",
        comment: null,
        created_at: "2026-01-01T00:00:00Z",
      }),
    ).rejects.toBeInstanceOf(StorageFullError);
    expect(memStore.storageFull).toBe(true);
    await expect(memStore.deleteFeedback("f-1")).rejects.toBeInstanceOf(StorageFullError);
  });

  it("restores older snapshots that omit feedback without failing", async () => {
    const store = await makeStore();
    await store.putFeedback({
      id: "f-old",
      conversation_id: "c-old",
      message_id: "m-old",
      type: "positive",
      comment: null,
      created_at: "2026-01-01T00:00:00Z",
    });

    await store.restore({
      version: 1,
      jobs: [],
      steps: [],
      outcomes: [],
      evidence: [],
      observations: [],
      conversations: [],
      turns: [],
    });
    expect(await store.listFeedback()).toEqual([]);
    store.close();
  });
});

function conversation(id: string, updatedAt: string) {
  return {
    id,
    title: id,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: updatedAt,
    head_id: null,
  };
}

function turn(conversationId: string, messageId: string) {
  return {
    conversation_id: conversationId,
    role: "user" as const,
    content: "hi",
    created_at: "2026-01-01T00:00:00Z",
    message_id: messageId,
    parent_id: null,
  };
}

function job(id: string, name: string): StoredJob {
  return {
    id,
    name,
    description: "",
    seq: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function step(id: string): StoredStep {
  return {
    id,
    job_id: "j-1",
    name: "Step",
    order: 1,
    seq: 2,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

function outcome(id: string): StoredOutcome {
  return {
    id,
    job_id: "j-1",
    statement: "Minimize the time it takes to decide.",
    importance: 8,
    satisfaction: 3,
    opportunity_score: 13,
    step_id: "s-1",
    seq: 3,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };
}

/**
 * Seed a v1 database with a row in all seven stores, using the schema the
 * previous release created. This is the fixture the migration must carry
 * forward; the v2 migration is not involved in writing it.
 */
async function seedV1(): Promise<void> {
  const legacy = await openDB(DB_NAME, 1, {
    upgrade(database) {
      database.createObjectStore("meta", { keyPath: "key" });
      const jobs = database.createObjectStore("jobs", { keyPath: "id" });
      jobs.createIndex("by-seq", "seq");
      const steps = database.createObjectStore("steps", { keyPath: "id" });
      steps.createIndex("by-job", "job_id");
      steps.createIndex("by-seq", "seq");
      const outcomes = database.createObjectStore("outcomes", { keyPath: "id" });
      outcomes.createIndex("by-job", "job_id");
      outcomes.createIndex("by-seq", "seq");
      const observations = database.createObjectStore("observations", {
        keyPath: "id",
      });
      observations.createIndex("by-created", "created_at");
      const conversations = database.createObjectStore("conversations", {
        keyPath: "id",
      });
      conversations.createIndex("by-updated", "updated_at");
      const turns = database.createObjectStore("turns", {
        keyPath: "id",
        autoIncrement: true,
      });
      turns.createIndex("by-conversation", "conversation_id");
    },
  });
  await legacy.put("meta", { key: "seq", value: 3 });
  await legacy.put("jobs", job("j-1", "Legacy Job"));
  await legacy.put("steps", step("s-1"));
  await legacy.put("outcomes", outcome("o-1"));
  await legacy.put("observations", {
    id: "ob-1",
    kind: "business",
    text: "Legacy observation",
    data: {},
    status: "confirmed",
    confidence: 0.5,
    source_turn: null,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  });
  await legacy.put("conversations", conversation("c-1", "2026-01-01T00:00:00Z"));
  await legacy.put("turns", turn("c-1", "m-1") as StoredTurn);
  legacy.close();
}

/** Every row in every store, keyed by store name, read from a live database. */
async function rowsOf(name: string, version: number) {
  const db = await openDB(name, version);
  const stores = Array.from(db.objectStoreNames).sort();
  const rows: Record<string, unknown[]> = {};
  for (const store of stores) {
    rows[store] = await db.getAll(store);
  }
  db.close();
  return rows;
}

/** The current schema written out, so the migrated shape is asserted, not assumed. */
function expectedSchema() {
  return [
    {
      store: "alternative_links",
      keyPath: ["outcome_id", "alternative_id"],
      autoIncrement: false,
      indexes: ["by-alternative", "by-outcome", "by-seq"],
    },
    {
      store: "alternatives",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-job", "by-seq"],
    },
    {
      store: "conversations",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-updated"],
    },
    {
      store: "evidence",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-job", "by-seq"],
    },
    {
      store: "feedback",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-message"],
    },
    {
      store: "interview_drafts",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-job", "by-updated"],
    },
    {
      store: "jobs",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-seq"],
    },
    {
      store: "meta",
      keyPath: "key",
      autoIncrement: false,
      indexes: [],
    },
    {
      store: "notices",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-at"],
    },
    {
      store: "observations",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-created"],
    },
    {
      store: "outbox",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-created", "by-state"],
    },
    {
      store: "outcomes",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-job", "by-seq"],
    },
    {
      store: "receipts",
      keyPath: "recordId",
      autoIncrement: false,
      indexes: ["by-seq"],
    },
    {
      store: "score_snapshots",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-outcome"],
    },
    {
      store: "secrets",
      keyPath: "name",
      autoIncrement: false,
      indexes: [],
    },
    {
      store: "signals",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-created"],
    },
    {
      store: "steps",
      keyPath: "id",
      autoIncrement: false,
      indexes: ["by-job", "by-seq"],
    },
    {
      store: "turns",
      keyPath: "id",
      autoIncrement: true,
      indexes: ["by-conversation"],
    },
  ];
}

describe("IndexedDbLocalStore persistence ask (#519)", () => {
  const job: StoredJob = {
    id: "j-1",
    name: "Job",
    description: "",
    seq: 1,
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
  };

  function stubStorage(value: unknown): () => void {
    const original = Object.getOwnPropertyDescriptor(navigator, "storage");
    Object.defineProperty(navigator, "storage", { configurable: true, value });
    return () => {
      if (original) {
        Object.defineProperty(navigator, "storage", original);
      } else {
        Object.defineProperty(navigator, "storage", {
          configurable: true,
          writable: true,
          value: undefined,
        });
      }
    };
  }

  it("asks the browser to keep its data once, after the first successful write", async () => {
    const persist = vi.fn(async () => true);
    const restore = stubStorage({ persist, persisted: async () => true });
    try {
      const store = await makeStore();
      await store.putJob(job);
      await store.putJob({ ...job, id: "j-2" });
      store.close();

      expect(persist).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("still writes when asking for persistence is refused", async () => {
    const persist = vi.fn(async () => {
      throw new Error("denied");
    });
    const restore = stubStorage({ persist, persisted: async () => false });
    try {
      const store = await makeStore();
      await store.putJob(job);
      const jobs = await store.listJobs();
      store.close();

      expect(jobs).toHaveLength(1);
      expect(persist).toHaveBeenCalledTimes(1);
    } finally {
      restore();
    }
  });

  it("writes normally when the browser has no storage manager to ask", async () => {
    const restore = stubStorage(undefined);
    try {
      const store = await makeStore();
      await store.putJob(job);
      const jobs = await store.listJobs();
      store.close();

      expect(jobs).toHaveLength(1);
    } finally {
      restore();
    }
  });
});

describe("receipt mutations respect StorageWriteGuard", () => {
  const receipt = {
    recordId: "o-1",
    kind: "outcome" as const,
    state: "pending" as const,
    attempts: 1,
    error: null,
    at: "2026-01-01T00:00:00Z",
    seq: 1,
  };

  it("pauses IndexedDbLocalStore and notifies subscribers when putReceipt hits quota", async () => {
    const store = await makeStore();
    const onFull = vi.fn();
    store.subscribeStorageFull(onFull);

    const putSpy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    const deleteSpy = vi.spyOn(IDBObjectStore.prototype, "delete");

    try {
      await expect(store.putReceipt(receipt)).rejects.toBeInstanceOf(StorageFullError);
      expect(store.storageFull).toBe(true);
      expect(onFull).toHaveBeenCalledTimes(1);

      // Paused store refuses subsequent receipt mutations before touching IDB.
      await expect(store.putReceipt(receipt)).rejects.toBeInstanceOf(StorageFullError);
      await expect(store.deleteReceipt("o-1")).rejects.toBeInstanceOf(StorageFullError);
      expect(putSpy).toHaveBeenCalledTimes(1);
      expect(deleteSpy).not.toHaveBeenCalled();
    } finally {
      putSpy.mockRestore();
      deleteSpy.mockRestore();
      store.close();
    }
  });

  it("pauses MemoryLocalStore on quota errors and blocks later receipt mutations", async () => {
    const store = new MemoryLocalStore();
    const onFull = vi.fn();
    store.subscribeStorageFull(onFull);

    const setSpy = vi.spyOn(Map.prototype, "set").mockImplementationOnce(() => {
      throw new DOMException("Quota exceeded", "QuotaExceededError");
    });
    const deleteSpy = vi.spyOn(Map.prototype, "delete");

    try {
      await expect(store.putReceipt(receipt)).rejects.toBeInstanceOf(StorageFullError);
      expect(store.storageFull).toBe(true);
      expect(onFull).toHaveBeenCalledTimes(1);

      await expect(store.putReceipt(receipt)).rejects.toBeInstanceOf(StorageFullError);
      await expect(store.deleteReceipt("o-1")).rejects.toBeInstanceOf(StorageFullError);
      expect(setSpy).toHaveBeenCalledTimes(1);
      expect(deleteSpy).not.toHaveBeenCalled();
    } finally {
      setSpy.mockRestore();
      deleteSpy.mockRestore();
      store.close();
    }
  });
});
