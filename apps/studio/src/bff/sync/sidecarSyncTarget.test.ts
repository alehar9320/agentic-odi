import { describe, expect, it, vi } from "vitest";

import { sidecarSyncTarget } from "./sidecarSyncTarget";
import { SyncConflictError } from "./types";
import type { OutboxRecord } from "../store/types";

function record(overrides: Partial<OutboxRecord> = {}): OutboxRecord {
  return {
    id: "rec-1",
    kind: "create",
    entity: "job",
    local_id: "job-1",
    server_id: null,
    payload: { name: "A job" },
    depends_on: [],
    state: "pending",
    attempts: 0,
    last_error: null,
    created_at: "2026-01-01T00:00:00.000Z",
    acknowledged_at: null,
    ...overrides,
  };
}

function makeTarget(status = 200) {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    return new Response("", { status });
  });
  const target = sidecarSyncTarget({
    fetch: fetchImpl,
    url: (path) => `http://sidecar.test${path}`,
    probe: async () => true,
  });
  return { target, calls };
}

describe("sidecarSyncTarget", () => {
  it("creates a job with a POST and the record id as the idempotency key", async () => {
    const { target, calls } = makeTarget();

    await target.send(record({ kind: "create", entity: "job", payload: { name: "A job" } }));

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://sidecar.test/api/jobs");
    expect(calls[0].init?.method).toBe("POST");
    expect((calls[0].init?.headers as Record<string, string>)["Idempotency-Key"]).toBe("rec-1");
    expect(calls[0].init?.body).toBe(JSON.stringify({ name: "A job" }));
  });

  it("updates a job with a PATCH on its local id", async () => {
    const { target, calls } = makeTarget();

    await target.send(record({ kind: "update", entity: "job", local_id: "job-9", payload: { name: "New" } }));

    expect(calls[0].url).toBe("http://sidecar.test/api/jobs/job-9");
    expect(calls[0].init?.method).toBe("PATCH");
  });

  it("deletes a step with a DELETE and no body", async () => {
    const { target, calls } = makeTarget();

    await target.send(record({ kind: "delete", entity: "step", local_id: "step-3", payload: {} }));

    expect(calls[0].url).toBe("http://sidecar.test/api/steps/step-3");
    expect(calls[0].init?.method).toBe("DELETE");
    expect(calls[0].init?.body).toBeUndefined();
  });

  it("routes outcomes and evidence to their collections", async () => {
    const { target, calls } = makeTarget();

    await target.send(record({ kind: "create", entity: "outcome", local_id: "o-1", payload: {} }));
    await target.send(record({ kind: "create", entity: "evidence", local_id: "e-1", payload: {} }));

    expect(calls.map((call) => call.url)).toEqual([
      "http://sidecar.test/api/outcomes",
      "http://sidecar.test/api/evidence",
    ]);
  });

  it("throws on a server error so the drain keeps the record pending", async () => {
    const { target } = makeTarget(503);

    await expect(target.send(record())).rejects.toThrow(/503/);
  });

  it("throws a conflict error on 409 so the record is surfaced, not retried", async () => {
    const { target } = makeTarget(409);

    await expect(target.send(record())).rejects.toBeInstanceOf(SyncConflictError);
  });

  it("names an unknown entity instead of sending it", async () => {
    const { target, calls } = makeTarget();

    await expect(
      target.send(record({ entity: "mystery" as unknown as OutboxRecord["entity"] })),
    ).rejects.toThrow(/unknown entity/);
    expect(calls).toHaveLength(0);
  });

  it("reports readiness from the probe", async () => {
    const ready = sidecarSyncTarget({ fetch: vi.fn(), probe: async () => true });
    const notReady = sidecarSyncTarget({ fetch: vi.fn(), probe: async () => false });

    await expect(ready.isReady()).resolves.toBe(true);
    await expect(notReady.isReady()).resolves.toBe(false);
  });
});
