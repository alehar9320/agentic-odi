import { describe, expect, it, vi } from "vitest";

import { MemoryLocalStore } from "../store/memoryStore";
import type { OutboxRecord } from "../store/types";
import { startOutboxSync } from "./startOutboxSync";
import type { SyncTarget } from "./types";

function record(id: string): OutboxRecord {
  return {
    id,
    kind: "create",
    entity: "job",
    local_id: `local-${id}`,
    server_id: null,
    payload: { name: id },
    depends_on: [],
    state: "pending",
    attempts: 0,
    last_error: null,
    created_at: "2026-01-01T00:00:00.000Z",
    acknowledged_at: null,
  };
}

function target(ready: boolean): SyncTarget & { sent: string[] } {
  const sent: string[] = [];
  return {
    id: "sidecar",
    sent,
    isReady: async () => ready,
    async send(entry) {
      sent.push(entry.id);
    },
  };
}

describe("startOutboxSync", () => {
  it("sends nothing while the target is unreachable", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record("a"));
    const sync = target(false);
    const handle = startOutboxSync({ store, target: sync, intervalMs: 1_000_000 });

    try {
      await expect(handle.flush()).resolves.toBe(0);
      expect(sync.sent).toEqual([]);
    } finally {
      handle.stop();
    }
  });

  it("drains the outbox once the target is reachable, and only once", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record("a"));
    await store.enqueueOutbox(record("b"));
    const sync = target(true);
    const handle = startOutboxSync({ store, target: sync, intervalMs: 1_000_000 });

    try {
      await expect(handle.flush()).resolves.toBe(2);
      expect(sync.sent.sort()).toEqual(["a", "b"]);
      // A second drain sends nothing: acknowledged records are skipped, so the
      // work reaches the sidecar exactly once.
      await expect(handle.flush()).resolves.toBe(0);
      expect(sync.sent.sort()).toEqual(["a", "b"]);
    } finally {
      handle.stop();
    }
  });

  it("shares one run across overlapping flushes", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record("a"));
    const send = vi.fn(async () => undefined);
    const sync: SyncTarget = { id: "sidecar", isReady: async () => true, send };
    const handle = startOutboxSync({ store, target: sync, intervalMs: 1_000_000 });

    try {
      const [first, second] = await Promise.all([handle.flush(), handle.flush()]);
      expect(first).toBe(1);
      expect(second).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      handle.stop();
    }
  });
});
