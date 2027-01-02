import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DRAIN_LOCK_NAME, drainOutbox } from "./outbox";
import { MemoryLocalStore } from "./store/memoryStore";
import type { OutboxRecord } from "./store/types";

function record(overrides: Partial<OutboxRecord> = {}): OutboxRecord {
  return {
    id: "rec",
    kind: "create",
    entity: "job",
    local_id: null,
    server_id: null,
    payload: {},
    depends_on: [],
    state: "pending",
    attempts: 0,
    last_error: null,
    created_at: "2026-01-01T00:00:00.000Z",
    acknowledged_at: null,
    ...overrides,
  };
}

/** A LockManager that grants `ifAvailable` requests and refuses otherwise. */
class FakeLockManager {
  readonly held = new Set<string>();
  readonly names: string[] = [];

  async request(
    name: string,
    optionsOrCallback: LockOptions | ((lock: Lock | null) => unknown),
    maybeCallback?: (lock: Lock | null) => unknown,
  ): Promise<unknown> {
    const options = typeof optionsOrCallback === "function" ? {} : optionsOrCallback;
    const callback =
      typeof optionsOrCallback === "function" ? optionsOrCallback : maybeCallback;
    this.names.push(name);
    if (this.held.has(name)) {
      if (options.ifAvailable) {
        return callback?.(null);
      }
      throw new Error("this fake never queues a blocking request");
    }
    this.held.add(name);
    try {
      return await callback?.({ name } as Lock);
    } finally {
      this.held.delete(name);
    }
  }
}

function stubLocks(manager: FakeLockManager): void {
  Object.defineProperty(navigator, "locks", {
    value: manager,
    configurable: true,
    writable: true,
  });
}

function removeLocks(): void {
  delete (navigator as unknown as { locks?: unknown }).locks;
}

beforeEach(() => {
  removeLocks();
});

afterEach(() => {
  removeLocks();
  vi.useRealTimers();
});

describe("drainOutbox with a select filter", () => {
  it("sends only the records the filter accepts, leaving the rest pending", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "capture-1", entity: "outcome", kind: "create" }));
    await store.enqueueOutbox(record({ id: "edit-1", entity: "job", kind: "update" }));

    const sent: string[] = [];
    const outcome = await drainOutbox({
      store,
      send: (entry) => {
        sent.push(entry.id);
      },
      select: (entry) => entry.entity === "outcome" && entry.kind === "create",
    });

    expect(outcome.sent).toBe(1);
    expect(sent).toEqual(["capture-1"]);
    // The record the filter skipped is untouched, so the path that owns it
    // still finds it pending.
    expect(await store.getOutbox("edit-1")).toMatchObject({ state: "pending" });
  });

  it("skips a record the send marked failed, so it is not acknowledged", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "capture-1" }));

    const outcome = await drainOutbox({
      store,
      send: async (entry) => {
        // The replay marked this one failed; the drain must not overwrite that.
        await store.putOutbox({ ...entry, state: "failed", last_error: "refused" });
      },
    });

    expect(outcome.sent).toBe(0);
    expect(await store.getOutbox("capture-1")).toMatchObject({
      state: "failed",
      last_error: "refused",
    });
  });

  it("does not restore a discarded record when send succeeds or rejects", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "cap-ok" }));
    await store.enqueueOutbox(record({ id: "cap-err" }));

    const outcome = await drainOutbox({
      store,
      send: async (entry) => {
        await store.deleteOutbox(entry.id);
        if (entry.id === "cap-err") {
          throw new TypeError("Failed to fetch");
        }
        return { serverId: "srv-1" };
      },
    });

    expect(outcome.sent).toBe(0);
    expect(outcome.failed).toBe(0);
    expect(await store.getOutbox("cap-ok")).toBeUndefined();
    expect(await store.getOutbox("cap-err")).toBeUndefined();
  });
});

describe("drainOutbox with navigator.locks", () => {
  it("sends each record once when two drains race", async () => {
    const locks = new FakeLockManager();
    stubLocks(locks);
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "a" }));
    await store.enqueueOutbox(record({ id: "b" }));

    const sent: string[] = [];
    const send = (entry: OutboxRecord) => {
      sent.push(entry.id);
    };

    const [first, second] = await Promise.all([
      drainOutbox({ store, send }),
      drainOutbox({ store, send }),
    ]);

    expect(sent.sort()).toEqual(["a", "b"]);
    expect(first.ran).toBe(true);
    expect(second.ran).toBe(false);
    expect(second.reason).toBe("locked");
    // Both drains ask for the same origin-wide lock; only one is granted.
    expect(locks.names).toEqual([DRAIN_LOCK_NAME, DRAIN_LOCK_NAME]);
    // Only one mechanism runs: the lock, never the lease.
    expect(await store.getDrainLease()).toBeNull();
  });

  it("falls back to the lease when the lock manager refuses", async () => {
    const refusing = {
      request: () => Promise.reject(new Error("locks unavailable")),
    } as unknown as LockManager;
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "a" }));

    const sent: string[] = [];
    const outcome = await drainOutbox({
      store,
      send: (entry) => {
        sent.push(entry.id);
      },
      locks: refusing,
    });

    expect(sent).toEqual(["a"]);
    expect(outcome.ran).toBe(true);
    // The lease is released once the drain finishes.
    expect(await store.getDrainLease()).toBeNull();
  });
});

describe("drainOutbox resuming after the holder closes", () => {
  it("lets the next drain pick up records the first left pending", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "a" }));
    const sent: string[] = [];

    // The first drain sends "a" and releases the lease.
    await drainOutbox({ store, send: (entry) => void sent.push(entry.id) });
    expect(sent).toEqual(["a"]);

    // A record queued afterwards is drained by the next trigger.
    await store.enqueueOutbox(record({ id: "b", created_at: "2026-01-01T00:00:01.000Z" }));
    const second = await drainOutbox({
      store,
      send: (entry) => void sent.push(entry.id),
    });
    expect(sent).toEqual(["a", "b"]);
    expect(second.ran).toBe(true);
  });
});

describe("drainOutbox without navigator.locks", () => {
  it("sends each record once when two drains race", async () => {
    expect((navigator as unknown as { locks?: unknown }).locks).toBeUndefined();
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "a" }));
    await store.enqueueOutbox(record({ id: "b" }));

    const sent: string[] = [];
    const send = (entry: OutboxRecord) => {
      sent.push(entry.id);
    };

    const [first, second] = await Promise.all([
      drainOutbox({ store, send }),
      drainOutbox({ store, send }),
    ]);

    expect(sent.sort()).toEqual(["a", "b"]);
    expect(first.ran).toBe(true);
    expect(second.ran).toBe(false);
    expect(second.reason).toBe("lease-held");
    // The winner releases the lease when it finishes.
    expect(await store.getDrainLease()).toBeNull();
  });

  it("reclaims a crashed holder's lease after it expires", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "a" }));
    const ttl = 1_000;
    // A drain that crashed left its lease behind.
    await store.claimDrainLease("ghost", 10_000, ttl);

    const sent: string[] = [];
    const send = (entry: OutboxRecord) => {
      sent.push(entry.id);
    };

    // Before expiry the stale lease still holds the queue back.
    const blocked = await drainOutbox({ store, send, now: () => 10_500 });
    expect(blocked.ran).toBe(false);
    expect(blocked.reason).toBe("lease-held");
    expect(sent).toEqual([]);

    // Past expiry the next drain reclaims it and drains.
    const reclaimed = await drainOutbox({
      store,
      send,
      now: () => 10_000 + ttl + 1,
    });
    expect(reclaimed.ran).toBe(true);
    expect(sent).toEqual(["a"]);
  });

  it("renews the lease while the drain runs", async () => {
    vi.useFakeTimers();
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "a" }));

    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let clock = 1_000;
    const running = drainOutbox({
      store,
      send: () => gate,
      holder: "h",
      leaseTtlMs: 100,
      now: () => clock,
    });

    await vi.advanceTimersByTimeAsync(0);
    expect((await store.getDrainLease())?.holder).toBe("h");

    // Move past the original expiry; the renewal keeps the claim alive.
    clock = 1_100;
    await vi.advanceTimersByTimeAsync(60);
    const renewed = await store.getDrainLease();
    expect(renewed?.holder).toBe("h");
    expect(renewed?.expires_at).toBe(1_200);

    release();
    await running;
    expect(await store.getDrainLease()).toBeNull();
  });
});

describe("drain lease ownership", () => {
  it("only renews and releases the lease a holder owns", async () => {
    const store = new MemoryLocalStore();
    expect(await store.claimDrainLease("a", 0, 1_000)).toBeNull();

    expect(await store.renewDrainLease("b", 10, 1_000)).toBe(false);
    expect(await store.releaseDrainLease("b")).toBe(false);

    expect(await store.renewDrainLease("a", 10, 1_000)).toBe(true);
    expect(await store.getDrainLease()).toEqual({ holder: "a", expires_at: 1_010 });

    expect(await store.releaseDrainLease("a")).toBe(true);
    expect(await store.getDrainLease()).toBeNull();
  });

  it("lets the same holder re-claim its own lease without contention", async () => {
    const store = new MemoryLocalStore();
    expect(await store.claimDrainLease("a", 0, 1_000)).toBeNull();
    expect(await store.claimDrainLease("a", 10, 1_000)).toBeNull();
  });
});

describe("drainOutbox failure accounting", () => {
  it("a failing head record does not block later records in the same drain", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "r1" }));
    await store.enqueueOutbox(record({ id: "r2", created_at: "2026-01-01T00:00:01.000Z" }));

    const attempted: string[] = [];
    const send = (entry: OutboxRecord) => {
      attempted.push(entry.id);
      if (entry.id === "r1") {
        throw new Error("400 permanent");
      }
    };

    const outcome = await drainOutbox({ store, send, maxAttempts: 3 });

    expect(attempted).toEqual(["r1", "r2"]);
    expect(outcome.ran).toBe(true);
    expect(outcome.sent).toBe(1);
    expect(outcome.failed).toBe(0);

    const r1 = await store.getOutbox("r1");
    expect(r1?.state).toBe("pending");
    expect(r1?.attempts).toBe(1);
    expect(r1?.last_error).toContain("400 permanent");

    const r2 = await store.getOutbox("r2");
    expect(r2?.state).toBe("acknowledged");
    expect(r2?.attempts).toBe(1);
  });

  it("dead-letters a record at maxAttempts and never retries it", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "r1" }));

    const attempted: string[] = [];
    const send = (entry: OutboxRecord) => {
      attempted.push(entry.id);
      throw new Error("400 permanent");
    };

    const first = await drainOutbox({ store, send, maxAttempts: 2 });
    expect(first.failed).toBe(0);
    expect((await store.getOutbox("r1"))?.state).toBe("pending");

    const second = await drainOutbox({ store, send, maxAttempts: 2 });
    expect(second.failed).toBe(1);
    const dead = await store.getOutbox("r1");
    expect(dead?.state).toBe("failed");
    expect(dead?.attempts).toBe(2);
    expect(dead?.last_error).toContain("400 permanent");

    // Later records flow again, and the dead record is not retried.
    await store.enqueueOutbox(record({ id: "r3", created_at: "2026-01-01T00:00:02.000Z" }));
    const sentLater: string[] = [];
    const third = await drainOutbox({
      store,
      send: (entry) => void sentLater.push(entry.id),
      maxAttempts: 2,
    });
    expect(sentLater).toEqual(["r3"]);
    expect(third.sent).toBe(1);
    expect(third.failed).toBe(0);
    expect(attempted).toEqual(["r1", "r1"]);
  });

  it("skips a dependent while its dependency is unacknowledged", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "p" }));
    await store.enqueueOutbox(
      record({ id: "c", depends_on: ["p"], created_at: "2026-01-01T00:00:01.000Z" }),
    );

    const attempted: string[] = [];
    await drainOutbox({
      store,
      send: (entry) => {
        attempted.push(entry.id);
        throw new Error("400 permanent");
      },
      maxAttempts: 5,
    });

    expect(attempted).toEqual(["p"]);
    const child = await store.getOutbox("c");
    expect(child?.state).toBe("pending");
    expect(child?.attempts).toBe(0);
  });

  it("clears last_error on success", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "r1", attempts: 2, last_error: "old error" }));

    await drainOutbox({ store, send: () => undefined });

    const stored = await store.getOutbox("r1");
    expect(stored?.state).toBe("acknowledged");
    expect(stored?.attempts).toBe(3);
    expect(stored?.last_error).toBeNull();
  });

  it("marks a record conflict, not failed, when the target reports one", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(record({ id: "r1" }));

    const conflict = Object.assign(new Error("duplicate"), { outboxState: "conflict" });
    const outcome = await drainOutbox({
      store,
      send: () => {
        throw conflict;
      },
      maxAttempts: 1,
    });

    expect(outcome.failed).toBe(0);
    const stored = await store.getOutbox("r1");
    expect(stored?.state).toBe("conflict");
    expect(stored?.last_error).toBe("duplicate");
  });

  it("persists server_id from creates and translates local ids in later updates, children, and drains", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(
      record({
        id: "r-job",
        kind: "create",
        entity: "job",
        local_id: "j-local",
        payload: { name: "Job" },
        created_at: "2026-01-01T00:00:00.000Z",
      }),
    );
    await store.enqueueOutbox(
      record({
        id: "r-step",
        kind: "create",
        entity: "step",
        local_id: "s-local",
        payload: { job_id: "j-local", name: "Step", order: 1 },
        created_at: "2026-01-01T00:00:01.000Z",
      }),
    );
    await store.enqueueOutbox(
      record({
        id: "r-out",
        kind: "create",
        entity: "outcome",
        local_id: "o-local",
        payload: { job_id: "j-local", step_id: "s-local", statement: "Minimize wait" },
        created_at: "2026-01-01T00:00:02.000Z",
      }),
    );
    await store.enqueueOutbox(
      record({
        id: "r-ev",
        kind: "create",
        entity: "evidence",
        local_id: "e-local",
        payload: { job_id: "j-local", step_id: "s-local", outcome_id: "o-local", name: "Quote" },
        created_at: "2026-01-01T00:00:03.000Z",
      }),
    );
    await store.enqueueOutbox(
      record({
        id: "r-ev-link",
        kind: "update",
        entity: "evidence",
        local_id: "e-local",
        payload: { outcome_id: "o-local" },
        created_at: "2026-01-01T00:00:04.000Z",
      }),
    );

    const seen: OutboxRecord[] = [];
    const serverByRecord: Record<string, string> = {
      "r-job": "j-server",
      "r-step": "s-server",
      "r-out": "o-server",
      "r-ev": "e-server",
    };
    await drainOutbox({
      store,
      send: (entry) => {
        seen.push(entry);
        return serverByRecord[entry.id] ? { serverId: serverByRecord[entry.id] } : undefined;
      },
    });

    expect(seen.map((item) => item.id)).toEqual(["r-job", "r-step", "r-out", "r-ev", "r-ev-link"]);
    expect(seen[1].payload).toEqual({ job_id: "j-server", name: "Step", order: 1 });
    expect(seen[2].payload).toEqual({
      job_id: "j-server",
      step_id: "s-server",
      statement: "Minimize wait",
    });
    expect(seen[3].payload).toEqual({
      job_id: "j-server",
      step_id: "s-server",
      outcome_id: "o-server",
      name: "Quote",
    });
    expect(seen[4].server_id).toBe("e-server");
    expect(seen[4].payload).toEqual({ outcome_id: "o-server" });
    expect((await store.getOutbox("r-job"))?.server_id).toBe("j-server");

    // A later drain for a subsequent edit still translates local_id -> server_id.
    await store.enqueueOutbox(
      record({
        id: "r-job-patch",
        kind: "update",
        entity: "job",
        local_id: "j-local",
        payload: { name: "Renamed" },
        created_at: "2026-01-01T00:00:05.000Z",
      }),
    );
    await drainOutbox({
      store,
      send: (entry) => {
        seen.push(entry);
      },
    });
    expect(seen[5].id).toBe("r-job-patch");
    expect(seen[5].server_id).toBe("j-server");
  });

  it("holds child and update records when an earlier create of their target or parent failed", async () => {
    const store = new MemoryLocalStore();
    await store.enqueueOutbox(
      record({
        id: "r-job",
        kind: "create",
        entity: "job",
        local_id: "j-local",
        payload: { name: "Job" },
        created_at: "2026-01-01T00:00:00.000Z",
      }),
    );
    await store.enqueueOutbox(
      record({
        id: "r-job-upd",
        kind: "update",
        entity: "job",
        local_id: "j-local",
        payload: { name: "Edited" },
        created_at: "2026-01-01T00:00:01.000Z",
      }),
    );
    await store.enqueueOutbox(
      record({
        id: "r-out",
        kind: "create",
        entity: "outcome",
        local_id: "o-local",
        payload: { job_id: "j-local", statement: "Minimize wait" },
        created_at: "2026-01-01T00:00:02.000Z",
      }),
    );

    const attempted: string[] = [];
    await drainOutbox({
      store,
      send: (entry) => {
        attempted.push(entry.id);
        throw new Error("503 down");
      },
    });

    expect(attempted).toEqual(["r-job"]);
    expect((await store.getOutbox("r-job-upd"))?.attempts).toBe(0);
    expect((await store.getOutbox("r-out"))?.attempts).toBe(0);
  });
});
