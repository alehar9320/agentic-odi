import { afterEach, describe, expect, it, vi } from "vitest";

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

afterEach(() => {
  vi.useRealTimers();
});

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

  it("releases the running guard when isReady stalls past callTimeoutMs", async () => {
    vi.useFakeTimers();
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record("a"));
    let ready = false;
    const isReady = vi.fn(() => (ready ? Promise.resolve(true) : new Promise<boolean>(() => undefined)));
    const send = vi.fn(async () => undefined);
    const handle = startOutboxSync({
      store,
      target: { id: "sidecar", isReady, send },
      intervalMs: 1_000_000,
      callTimeoutMs: 50,
    });

    try {
      const firstFlush = handle.flush();
      const caught = firstFlush.catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(60);
      const err = await caught;
      expect(err).toBeInstanceOf(Error);
      expect((err as Error).message).toContain("timed out");

      // Subsequent flush starts a fresh run instead of returning the stalled promise.
      ready = true;
      await expect(handle.flush()).resolves.toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      handle.stop();
    }
  });

  it("times out a stalled send, keeps the record pending, and allows a later flush", async () => {
    vi.useFakeTimers();
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record("a"));
    let stall = true;
    const send = vi.fn(() => (stall ? new Promise<void>(() => undefined) : Promise.resolve()));
    const handle = startOutboxSync({
      store,
      target: { id: "sidecar", isReady: async () => true, send },
      intervalMs: 1_000_000,
      callTimeoutMs: 50,
    });

    try {
      const firstFlush = handle.flush();
      await vi.advanceTimersByTimeAsync(60);
      await expect(firstFlush).resolves.toBe(0);

      const pending = await store.getOutbox("a");
      expect(pending?.state).toBe("pending");
      expect(pending?.attempts).toBe(1);
      expect(pending?.last_error).toContain("timed out");

      stall = false;
      await expect(handle.flush()).resolves.toBe(1);
      expect((await store.getOutbox("a"))?.state).toBe("acknowledged");
    } finally {
      handle.stop();
    }
  });
});
