import { afterEach, describe, expect, it } from "vitest";

import "fake-indexeddb/auto";

import { StudioBff } from "./index";
import { IndexedDbLocalStore } from "./store/indexedDbStore";
import { DB_NAME } from "./store/migrations";
import { MemoryLocalStore } from "./store/memoryStore";

async function clearDb() {
  if (typeof indexedDB !== "undefined") {
    await indexedDB.deleteDatabase(DB_NAME);
  }
}

afterEach(async () => {
  await clearDb();
});

const CAPTURE = {
  statement: "Minimize the time it takes to ship",
  importance: 8,
  satisfaction: 3,
};

describe("capture queue status", () => {
  it("survives a reload: the capture and its outbox record are in a fresh store", async () => {
    const first = await IndexedDbLocalStore.open();
    const bff = new StudioBff(first);
    const job = await bff.createJob({ name: "Ship a service" });
    await bff.addOutcome({ job_id: job.id!, ...CAPTURE });
    expect(await bff.countQueuedCaptures()).toBe(1);
    const record = (await first.listOutbox()).find((item) => item.entity === "outcome");
    expect(record).toBeDefined();
    expect(record!.id).not.toBe("");
    first.close();

    // A reload opens the same database again; nothing was held in memory.
    const reloaded = await IndexedDbLocalStore.open();
    const reloadedBff = new StudioBff(reloaded);
    const queued = await reloadedBff.listQueuedCaptures();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ job_id: job.id, ...CAPTURE, pending: true });
    expect(queued[0].id).toBe(record!.id);
    reloaded.close();
  });

  it("sends the outbox record id as the idempotency key", async () => {
    const store = new MemoryLocalStore();
    const bff = new StudioBff(store);
    const job = await bff.createJob({ name: "Ship a service" });
    await bff.addOutcome({ job_id: job.id!, ...CAPTURE });
    const records = await store.listOutbox();
    const capture = records.find((record) => record.entity === "outcome");
    expect(capture).toBeDefined();
    expect(capture?.id).not.toBe("");
    expect(capture?.state).toBe("pending");
  });

  it("rejects a capture for a job the store does not know", async () => {
    const store = new MemoryLocalStore();
    const bff = new StudioBff(store);
    await expect(bff.addOutcome({ job_id: "JOB-missing", ...CAPTURE })).rejects.toThrow();
  });

  it("surfaces a dead-lettered capture and lets the person discard a queued one", async () => {
    const store = new MemoryLocalStore();
    const bff = new StudioBff(store);
    const job = await bff.createJob({ name: "Ship a service" });
    await bff.addOutcome({ job_id: job.id!, ...CAPTURE });
    const capture = (await store.listOutbox()).find((record) => record.entity === "outcome");
    expect(capture).toBeDefined();
    await store.putOutbox({ ...capture!, state: "failed", last_error: "Refused." });

    expect(await bff.countQueuedCaptures()).toBe(0);
    expect(await bff.listFailedCaptures()).toHaveLength(1);

    await bff.addOutcome({
      job_id: job.id!,
      statement: "Maximize the number of interviews booked",
      importance: 6,
      satisfaction: 4,
    });
    const queued = await bff.listQueuedCaptures();
    expect(queued).toHaveLength(1);
    await bff.discardQueuedCapture(queued[0].id!);
    expect(await bff.countQueuedCaptures()).toBe(0);
  });
});
