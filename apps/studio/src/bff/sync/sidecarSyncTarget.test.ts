import { afterEach, describe, expect, it, vi } from "vitest";

import { STUDIO_TOKEN_KEY } from "../auth/session";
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

function makeTarget(status = 200, responseBody: unknown = "") {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push({ url, init });
    const raw =
      typeof responseBody === "string" ? responseBody : JSON.stringify(responseBody);
    return new Response(raw, { status });
  });
  const target = sidecarSyncTarget({
    fetch: fetchImpl,
    url: (path) => `http://sidecar.test${path}`,
    headers: () => ({ Authorization: "Bearer tok-test" }),
    probe: async () => true,
  });
  return { target, calls };
}

afterEach(() => {
  localStorage.removeItem(STUDIO_TOKEN_KEY);
});

describe("sidecarSyncTarget", () => {
  it("creates a job with a POST, auth header, mcp_url, and the record id as idempotency key", async () => {
    const { target, calls } = makeTarget(200, { id: "srv-job-1", name: "A job" });

    const result = await target.send(
      record({ kind: "create", entity: "job", payload: { name: "A job" } }),
    );

    expect(result).toEqual({ serverId: "srv-job-1" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://sidecar.test/api/jobs");
    expect(calls[0].init?.method).toBe("POST");
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers["Idempotency-Key"]).toBe("rec-1");
    expect(headers.Authorization).toBe("Bearer tok-test");
    expect(calls[0].init?.signal).toBeDefined();
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ name: "A job", mcp_url: "" });
  });

  it("sends a queued capture to the MCP server its record names", async () => {
    const { target, calls } = makeTarget(200, { id: "srv-outcome-1" });

    await target.send(
      record({
        kind: "create",
        entity: "outcome",
        local_id: "cap-1",
        payload: {
          mcp_url: "http://localhost:8000/mcp",
          job_id: "job-1",
          statement: "Minimize the time it takes to ship",
          importance: 8,
          satisfaction: 3,
          step_id: null,
        },
      }),
    );

    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0].init?.body))).toMatchObject({
      mcp_url: "http://localhost:8000/mcp",
      job_id: "job-1",
    });
  });

  it("updates and deletes using server_id when present, falling back to local_id", async () => {
    const { target, calls } = makeTarget();

    await target.send(
      record({
        kind: "update",
        entity: "job",
        local_id: "job-9",
        server_id: "srv-job-9",
        payload: { name: "New" },
      }),
    );
    await target.send(
      record({ kind: "delete", entity: "step", local_id: "step-3", server_id: null, payload: {} }),
    );

    expect(calls[0].url).toBe("http://sidecar.test/api/jobs/srv-job-9");
    expect(calls[0].init?.method).toBe("PATCH");
    expect(calls[1].url).toBe("http://sidecar.test/api/steps/step-3");
    expect(calls[1].init?.method).toBe("DELETE");
    expect(calls[1].init?.body).toBeUndefined();
  });

  it("converts step, outcome, and evidence create payloads to sidecar REST schemas", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (url.endsWith("/api/evidence")) {
        return new Response(JSON.stringify({ ok: true, result: { id: "srv-ev-1" } }), {
          status: 200,
        });
      }
      return new Response(JSON.stringify({ id: "srv-row" }), { status: 200 });
    });
    const target = sidecarSyncTarget({
      fetch: fetchImpl,
      url: (path) => `http://sidecar.test${path}`,
      probe: async () => true,
    });

    await target.send(
      record({
        kind: "create",
        entity: "step",
        local_id: "s-1",
        payload: { job_id: "j-1", name: "Define", order: 1 },
      }),
    );
    await target.send(
      record({
        kind: "create",
        entity: "outcome",
        local_id: "o-1",
        payload: { job_id: "j-1", statement: "Minimize time" },
      }),
    );
    const evResult = await target.send(
      record({
        kind: "create",
        entity: "evidence",
        local_id: "e-1",
        payload: { name: "Quote", content: "Takes too long" },
      }),
    );

    expect(calls.map((call) => call.url)).toEqual([
      "http://sidecar.test/api/steps",
      "http://sidecar.test/api/outcomes",
      "http://sidecar.test/api/evidence",
    ]);
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({
      job_id: "j-1",
      name: "Define",
      order: 1,
      mcp_url: "",
    });
    expect(JSON.parse(String(calls[1].init?.body))).toEqual({
      job_id: "j-1",
      statement: "Minimize time",
      mcp_url: "",
    });
    expect(JSON.parse(String(calls[2].init?.body))).toEqual({
      name: "Quote",
      content: "Takes too long",
      mcp_url: "",
      source_name: "manual",
      source_kind: "manual",
      item_type: "manual",
    });
    expect(evResult).toEqual({ serverId: "srv-ev-1" });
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

  it("authenticates the default readiness probe with the sidecar bearer token", async () => {
    localStorage.setItem(STUDIO_TOKEN_KEY, "secret-studio-token");
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ version: "0.1" }), { status: 200 });
    });
    const target = sidecarSyncTarget({
      fetch: fetchImpl,
      url: (path) => `http://sidecar.test${path}`,
    });

    await expect(target.isReady()).resolves.toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://sidecar.test/api/diagnostics");
    expect((calls[0].init?.headers as Record<string, string>).Authorization).toBe(
      "Bearer secret-studio-token",
    );
    expect(calls[0].init?.signal).toBeDefined();
  });

  it("reports readiness from a custom probe", async () => {
    const ready = sidecarSyncTarget({ fetch: vi.fn(), probe: async () => true });
    const notReady = sidecarSyncTarget({ fetch: vi.fn(), probe: async () => false });

    await expect(ready.isReady()).resolves.toBe(true);
    await expect(notReady.isReady()).resolves.toBe(false);
  });
});
