import { describe, expect, it, vi } from "vitest";

import type { CanvasData } from "../types";
import { SAMPLE_JOB_ID, SAMPLE_OUTCOME_ID, sampleRecordsForTour } from "../lib/sampleLoop";
import {
  isStarterRecordId,
  planSampleRemoval,
  removeSampleRecords,
  sampleRecordsIn,
  starterRecordsIn,
  type SampleCleanupActions,
} from "./sampleCleanup";

function actions(): SampleCleanupActions & {
  removed: { kind: string; id: string }[];
} {
  const removed: { kind: string; id: string }[] = [];
  return {
    removed,
    deleteEvidence: vi.fn(async (id: string) => {
      removed.push({ kind: "evidence", id });
    }),
    deleteOutcome: vi.fn(async (id: string) => {
      removed.push({ kind: "outcome", id });
    }),
    deleteStep: vi.fn(async (id: string) => {
      removed.push({ kind: "step", id });
    }),
    deleteJob: vi.fn(async (id: string) => {
      removed.push({ kind: "job", id });
    }),
  };
}

describe("sample cleanup", () => {
  it("plans children before parents", () => {
    const plan = planSampleRemoval(sampleRecordsForTour());

    const kinds = plan.map((record) => record.kind);
    expect(kinds.indexOf("evidence")).toBeLessThan(kinds.indexOf("job"));
    expect(kinds.indexOf("outcome")).toBeLessThan(kinds.indexOf("job"));
    expect(kinds.indexOf("step")).toBeLessThan(kinds.indexOf("job"));
  });

  it("de-duplicates a record that appears twice", () => {
    const plan = planSampleRemoval(sampleRecordsForTour(), sampleRecordsForTour());

    expect(plan).toHaveLength(sampleRecordsForTour().length);
  });

  it("only ever names sample ids, so a person's record can never match", () => {
    const canvas = {
      jobs: [{ id: SAMPLE_JOB_ID }, { id: "JOB-MINE" }],
      steps: [],
      outcomes: [{ id: SAMPLE_OUTCOME_ID }, { id: "O-MINE" }],
      evidence: [{ id: "E-MINE" }],
      source: "local" as const,
    } as unknown as CanvasData;

    const found = sampleRecordsIn(canvas).map((record) => record.id);
    expect(found).toContain(SAMPLE_JOB_ID);
    expect(found).toContain(SAMPLE_OUTCOME_ID);
    expect(found).not.toContain("JOB-MINE");
    expect(found).not.toContain("O-MINE");
    expect(found).not.toContain("E-MINE");
  });

  it("removes every sample record and reports the ids", async () => {
    const ops = actions();

    const removed = await removeSampleRecords(sampleRecordsForTour(), ops);

    expect(removed.sort()).toEqual(
      sampleRecordsForTour()
        .map((record) => record.id)
        .sort(),
    );
    expect(ops.removed).toHaveLength(sampleRecordsForTour().length);
  });

  it("does nothing when the canvas holds no sample records", async () => {
    const ops = actions();

    const removed = await removeSampleRecords(
      sampleRecordsIn({
        jobs: [{ id: "JOB-MINE" }],
        steps: [],
        outcomes: [],
        evidence: [],
        source: "local",
      }),
      ops,
    );

    expect(removed).toEqual([]);
    expect(ops.deleteJob).not.toHaveBeenCalled();
  });

  describe("isStarterRecordId", () => {
    it("matches SAMPLE-* ids", () => {
      expect(isStarterRecordId("SAMPLE-JOB")).toBe(true);
      expect(isStarterRecordId("SAMPLE-E1")).toBe(true);
      expect(isStarterRecordId("SAMPLE-O1")).toBe(true);
    });

    it("matches REF-* starter reference ids", () => {
      expect(isStarterRecordId("REF-yc-rfs-winter-2027-job")).toBe(true);
      expect(isStarterRecordId("REF-yc-rfs-winter-2027-outcome")).toBe(true);
      expect(isStarterRecordId("REF-any-slug-123")).toBe(true);
    });

    it("rejects user-created ids", () => {
      expect(isStarterRecordId("JOB-1")).toBe(false);
      expect(isStarterRecordId("O-1")).toBe(false);
      expect(isStarterRecordId("E-MINE")).toBe(false);
      expect(isStarterRecordId("")).toBe(false);
    });
  });

  describe("starterRecordsIn", () => {
    it("finds both SAMPLE-* and REF-* records in a canvas", () => {
      const canvas = {
        jobs: [{ id: "SAMPLE-JOB" }, { id: "REF-yc-rfs-job" }, { id: "JOB-MINE" }],
        steps: [{ id: "SAMPLE-STEP" }, { id: "REF-yc-rfs-step" }],
        outcomes: [{ id: "SAMPLE-O1" }, { id: "REF-yc-rfs-outcome" }, { id: "O-MINE" }],
        evidence: [{ id: "SAMPLE-E1" }, { id: "REF-yc-rfs-evidence" }, { id: "E-MINE" }],
        source: "local" as const,
      } as unknown as CanvasData;

      const found = starterRecordsIn(canvas);

      expect(found.map((r) => r.id)).toContain("SAMPLE-JOB");
      expect(found.map((r) => r.id)).toContain("REF-yc-rfs-job");
      expect(found.map((r) => r.id)).toContain("SAMPLE-STEP");
      expect(found.map((r) => r.id)).toContain("REF-yc-rfs-step");
      expect(found.map((r) => r.id)).toContain("SAMPLE-O1");
      expect(found.map((r) => r.id)).toContain("REF-yc-rfs-outcome");
      expect(found.map((r) => r.id)).toContain("SAMPLE-E1");
      expect(found.map((r) => r.id)).toContain("REF-yc-rfs-evidence");
      expect(found.map((r) => r.id)).not.toContain("JOB-MINE");
      expect(found.map((r) => r.id)).not.toContain("O-MINE");
      expect(found.map((r) => r.id)).not.toContain("E-MINE");
    });

    it("returns an empty array for a canvas with only user records", () => {
      const canvas = {
        jobs: [{ id: "JOB-1" }],
        steps: [],
        outcomes: [{ id: "O-1" }],
        evidence: [{ id: "E-1" }],
        source: "local" as const,
      } as unknown as CanvasData;

      expect(starterRecordsIn(canvas)).toEqual([]);
    });

    it("returns an empty array for null or undefined canvas", () => {
      expect(starterRecordsIn(null)).toEqual([]);
      expect(starterRecordsIn(undefined)).toEqual([]);
    });
  });
});
