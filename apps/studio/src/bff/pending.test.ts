import { describe, expect, it } from "vitest";

import type { CanvasData } from "../types";
import { applyPendingWrites } from "./pending";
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

function canvas(overrides: Partial<CanvasData> = {}): CanvasData {
  return { jobs: [], steps: [], outcomes: [], evidence: [], source: "local", ...overrides };
}

describe("applyPendingWrites create/delete ordering", () => {
  it("a job created then deleted offline does not resurrect", () => {
    const result = applyPendingWrites(canvas(), [
      record({ id: "1", kind: "create", entity: "job", local_id: "job-x", payload: { name: "Ghost" } }),
      record({ id: "2", kind: "delete", entity: "job", local_id: "job-x" }),
    ]);

    expect(result.jobs).toEqual([]);
  });

  it("a step created then deleted offline does not resurrect", () => {
    const result = applyPendingWrites(canvas(), [
      record({
        id: "1",
        kind: "create",
        entity: "step",
        local_id: "step-x",
        payload: { job_id: "job-1", name: "Ghost step", order: 1 },
      }),
      record({ id: "2", kind: "delete", entity: "step", local_id: "step-x" }),
    ]);

    expect(result.steps).toEqual([]);
  });

  it("an outcome created then deleted offline does not resurrect", () => {
    const result = applyPendingWrites(canvas(), [
      record({
        id: "1",
        kind: "create",
        entity: "outcome",
        local_id: "out-x",
        payload: { job_id: "job-1", statement: "Ghost outcome" },
      }),
      record({ id: "2", kind: "delete", entity: "outcome", local_id: "out-x" }),
    ]);

    expect(result.outcomes).toEqual([]);
  });

  it("evidence created then deleted offline does not resurrect", () => {
    const result = applyPendingWrites(canvas(), [
      record({
        id: "1",
        kind: "create",
        entity: "evidence",
        local_id: "ev-x",
        payload: { source_name: "Ghost source", source_kind: "manual" },
      }),
      record({ id: "2", kind: "delete", entity: "evidence", local_id: "ev-x" }),
    ]);

    expect(result.evidence).toEqual([]);
  });

  it("a delete followed by a create of the same id shows the create pending", () => {
    const result = applyPendingWrites(canvas(), [
      record({ id: "1", kind: "delete", entity: "job", local_id: "job-x" }),
      record({ id: "2", kind: "create", entity: "job", local_id: "job-x", payload: { name: "Back" } }),
    ]);

    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0].name).toBe("Back");
    expect(result.jobs[0].pending).toBe(true);
  });

  it("a pending create alone is still added, and a pending delete alone still hides", () => {
    const created = applyPendingWrites(canvas(), [
      record({ id: "1", kind: "create", entity: "job", local_id: "job-x", payload: { name: "New" } }),
    ]);
    expect(created.jobs).toHaveLength(1);
    expect(created.jobs[0].pending).toBe(true);

    const hidden = applyPendingWrites(
      canvas({ jobs: [{ id: "job-x", name: "Old", description: "" }] }),
      [record({ id: "2", kind: "delete", entity: "job", local_id: "job-x" })],
    );
    expect(hidden.jobs).toEqual([]);
  });

  it("a pending update still marks the surviving row pending", () => {
    const result = applyPendingWrites(
      canvas({ jobs: [{ id: "job-x", name: "Old", description: "" }] }),
      [record({ id: "1", kind: "update", entity: "job", local_id: "job-x", payload: { name: "Newer" } })],
    );

    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0].pending).toBe(true);
  });

  it("a pending evidence update marks the surviving evidence row pending", () => {
    const result = applyPendingWrites(
      canvas({
        evidence: [
          { id: "ev-x", name: "Call notes", content: "Quote", outcome_id: null },
        ],
      }),
      [
        record({
          id: "1",
          kind: "update",
          entity: "evidence",
          local_id: "ev-x",
          payload: { outcome_id: "out-1" },
        }),
      ],
    );

    expect(result.evidence).toHaveLength(1);
    expect(result.evidence?.[0].pending).toBe(true);
  });
});

describe("applyPendingWrites conflict surfacing", () => {
  it("keeps a conflicted create visible with conflict: true and records sync_conflicts", () => {
    const result = applyPendingWrites(
      canvas({
        provenance: {
          kind: "live",
          reason: "local_store",
          generated_at: "2026-01-01T00:00:00.000Z",
          record_counts: { jobs: 0, steps: 0, outcomes: 0, evidence: 0 },
        },
      }),
      [
        record({
          id: "c1",
          kind: "create",
          entity: "job",
          local_id: "job-c",
          state: "conflict",
          payload: { name: "Conflicted job" },
        }),
      ],
    );

    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0].conflict).toBe(true);
    expect(result.jobs[0].pending).toBeUndefined();
    expect(result.provenance?.kept_by_browser).toBe(true);
    expect(result.provenance?.sync_conflicts).toBe(1);
  });

  it("marks a conflicted update on the existing row", () => {
    const result = applyPendingWrites(
      canvas({ jobs: [{ id: "job-1", name: "Server name", description: "" }] }),
      [
        record({
          id: "u1",
          kind: "update",
          entity: "job",
          local_id: "job-1",
          state: "conflict",
          payload: { name: "Browser name" },
        }),
      ],
    );

    expect(result.jobs).toHaveLength(1);
    expect(result.jobs[0].conflict).toBe(true);
  });

  it("keeps a conflicted delete visible and marks the server row conflicted", () => {
    const result = applyPendingWrites(
      canvas({ outcomes: [{ id: "out-1", statement: "Keep me visible" }] }),
      [
        record({
          id: "d1",
          kind: "delete",
          entity: "outcome",
          local_id: "out-1",
          state: "conflict",
        }),
      ],
    );

    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0].conflict).toBe(true);
  });
});
