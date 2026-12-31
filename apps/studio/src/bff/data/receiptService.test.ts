import { afterEach, describe, expect, it } from "vitest";

import "fake-indexeddb/auto";

import { StudioBff } from "../index";
import { receiptAnnouncement } from "../../lib/receipts";
import { IndexedDbLocalStore } from "../store/indexedDbStore";
import { DB_NAME } from "../store/migrations";
import { MemoryLocalStore } from "../store/memoryStore";
import { ReceiptService } from "./receiptService";

function service() {
  return new ReceiptService(new MemoryLocalStore());
}

afterEach(async () => {
  if (typeof indexedDB !== "undefined") {
    await indexedDB.deleteDatabase(DB_NAME);
  }
});

describe("ReceiptService", () => {
  it("stores a receipt keyed by the record it describes", async () => {
    const receipts = service();
    await receipts.record("o-1", "outcome", "saved");
    const list = await receipts.list();
    expect(list).toHaveLength(1);
    expect(list[0].recordId).toBe("o-1");
    expect(list[0].state).toBe("saved");
  });

  it("replaces the receipt for a record rather than duplicating it", async () => {
    const receipts = service();
    await receipts.record("o-1", "outcome", "pending");
    await receipts.record("o-1", "outcome", "saved");
    const list = await receipts.list();
    expect(list).toHaveLength(1);
    expect(list[0].state).toBe("saved");
  });

  it("counts a retry without losing the original attempt count", async () => {
    const receipts = service();
    await receipts.record("o-1", "outcome", "pending");
    await receipts.record("o-1", "outcome", "failed", "offline");
    await receipts.record("o-1", "outcome", "pending");
    const list = await receipts.list();
    expect(list[0].attempts).toBe(2);
  });

  it("preserves active pending writes in both list and get before boot recovery", async () => {
    const receipts = service();
    await receipts.record("o-1", "outcome", "pending");
    expect((await receipts.get("o-1"))?.state).toBe("pending");
    expect((await receipts.list())[0].state).toBe("pending");
  });

  it("recovers interrupted pending writes on boot so list, get, and retry announcements agree", async () => {
    const store = new MemoryLocalStore();
    const beforeCrash = new ReceiptService(store);
    await beforeCrash.record("o-1", "outcome", "pending");

    // Reopening StudioBff runs boot recovery once at startup.
    const rebooted = new StudioBff(store);
    await rebooted.init();

    const listed = await rebooted.receipts.list();
    const fetched = await rebooted.receipts.get("o-1");
    expect(listed[0].state).toBe("failed");
    expect(listed[0].error).toBeTruthy();
    expect(fetched?.state).toBe("failed");

    const retried = await rebooted.receipts.record("o-1", "outcome", "pending");
    expect(retried.attempts).toBe(2);
    expect(receiptAnnouncement(fetched, retried)).toBe("Saving outcome…");
  });

  it("serializes overlapping pending attempts without losing increments", async () => {
    const memoryReceipts = service();
    await Promise.all([
      memoryReceipts.record("o-1", "outcome", "pending"),
      memoryReceipts.record("o-1", "outcome", "pending"),
    ]);
    expect((await memoryReceipts.get("o-1"))?.attempts).toBe(2);

    const idbStore = await IndexedDbLocalStore.open();
    try {
      const idbReceipts = new ReceiptService(idbStore);
      await Promise.all([
        idbReceipts.record("o-1", "outcome", "pending"),
        idbReceipts.record("o-1", "outcome", "pending"),
      ]);
      expect((await idbReceipts.get("o-1"))?.attempts).toBe(2);
    } finally {
      idbStore.close();
    }
  });

  it("forgets a receipt on clear", async () => {
    const receipts = service();
    await receipts.record("o-1", "outcome", "saved");
    await receipts.clear("o-1");
    expect(await receipts.list()).toEqual([]);
  });

  it("drops receipts when the workspace is cleared or restored", async () => {
    const store = new MemoryLocalStore();
    const receipts = new ReceiptService(store);
    await receipts.record("o-1", "outcome", "saved");
    await store.clearAll();
    expect(await receipts.list()).toEqual([]);

    await receipts.record("o-1", "outcome", "saved");
    await store.restore(await store.snapshot());
    expect(await receipts.list()).toEqual([]);
  });
});
