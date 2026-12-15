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
});

describe("starter reference cleanup", () => {
  const referenceCanvas: CanvasData = {
    source: "local",
    jobs: [{ id: "REF-yc-rfs-winter-2027-job-1" }, { id: "JOB-1" }],
    steps: [{ id: "REF-yc-rfs-winter-2027-step-1" }],
    outcomes: [
      { id: "REF-yc-rfs-winter-2027-outcome-1" },
      { id: "O-1" },
    ] as CanvasData["outcomes"],
    evidence: [{ id: "REF-yc-rfs-winter-2027-evidence-1" }] as CanvasData["evidence"],
  };

  it("recognises only ids this app minted for a reference", () => {
    expect(isStarterRecordId("REF-yc-rfs-winter-2027-outcome-1")).toBe(true);
    expect(isStarterRecordId("REF-x-1")).toBe(true);
    expect(isStarterRecordId("JOB-1")).toBe(false);
    expect(isStarterRecordId("O-1")).toBe(false);
    expect(isStarterRecordId("REF-")).toBe(false);
    expect(isStarterRecordId("REF-yc")).toBe(false);
    expect(isStarterRecordId("MY-REF-thing-1")).toBe(false);
  });

  it("collects the reference's records and leaves the person's own alone", () => {
    const records = starterRecordsIn(referenceCanvas);

    expect(records.map((record) => record.id).sort()).toEqual([
      "REF-yc-rfs-winter-2027-evidence-1",
      "REF-yc-rfs-winter-2027-job-1",
      "REF-yc-rfs-winter-2027-outcome-1",
      "REF-yc-rfs-winter-2027-step-1",
    ]);
    expect(records.some((record) => record.id === "JOB-1" || record.id === "O-1")).toBe(false);
  });

  it("deletes every reference record and no user record, children first", async () => {
    const ops = actions();

    const removed = await removeSampleRecords(
      planSampleRemoval(starterRecordsIn(referenceCanvas), sampleRecordsIn(referenceCanvas)),
      ops,
    );

    expect(removed).toHaveLength(4);
    expect(ops.removed.map((record) => record.id)).not.toContain("JOB-1");
    expect(ops.removed.map((record) => record.id)).not.toContain("O-1");
    expect(ops.deleteJob).toHaveBeenCalledTimes(1);
    expect(ops.deleteJob).toHaveBeenCalledWith("REF-yc-rfs-winter-2027-job-1");
  });

  it("plans nothing for a canvas of the person's own work", () => {
    expect(
      starterRecordsIn({
        source: "local",
        jobs: [{ id: "JOB-1" }],
        steps: [],
        outcomes: [],
        evidence: [],
      }),
    ).toEqual([]);
    expect(starterRecordsIn(null)).toEqual([]);
  });
});
