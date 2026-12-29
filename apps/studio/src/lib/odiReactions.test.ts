import { describe, expect, it, vi } from "vitest";

import {
  canvasSnapshot,
  emitOdiReaction,
  getOdiReaction,
  reactionForCanvasTransition,
  reactionForScoreSave,
  subscribeOdiReaction,
} from "./odiReactions";
import type { CanvasData } from "../types";

function canvas(overrides: Partial<CanvasData> = {}): CanvasData {
  return {
    jobs: [{ id: "job-1", name: "Close the month" }],
    steps: [],
    outcomes: [],
    source: "local",
    ...overrides,
  } as unknown as CanvasData;
}

function outcome(id: string, score: number | null) {
  return { id, job_id: "job-1", opportunity_score: score } as CanvasData["outcomes"][number];
}

function stepsForJob(jobId: string, count: number): CanvasData["steps"] {
  return Array.from({ length: count }, (_, index) => ({
    id: `${jobId}-step-${index}`,
    job_id: jobId,
    order: index + 1,
    stage: null,
  }));
}

describe("canvasSnapshot", () => {
  it("ignores a simulated canvas so sample data never counts as someone's work", () => {
    const snapshot = canvasSnapshot(
      canvas({
        provenance: { kind: "seed", reason: "demo", generated_at: "2026-01-01T00:00:00Z", record_counts: { jobs: 1, steps: 0, outcomes: 1, evidence: 0 } },
        outcomes: [outcome("o-1", 12)],
      }),
    );
    expect(snapshot.scoredOutcomeIds).toEqual([]);
    expect(snapshot.completeJobIds).toEqual([]);
  });

  it("collects scored outcomes and jobs whose steps cover every phase", () => {
    const snapshot = canvasSnapshot(
      canvas({
        outcomes: [outcome("o-1", 12), outcome("o-2", null)],
        steps: stepsForJob("job-1", 8),
      }),
    );
    expect(snapshot.scoredOutcomeIds).toEqual(["o-1"]);
    expect(snapshot.completeJobIds).toEqual(["job-1"]);
  });

  it("does not call a job complete with fewer than one step per phase", () => {
    const snapshot = canvasSnapshot(canvas({ steps: stepsForJob("job-1", 7) }));
    expect(snapshot.completeJobIds).toEqual([]);
  });
});

describe("reactionForCanvasTransition", () => {
  it("plays nothing when the canvas did not change", () => {
    const snapshot = canvasSnapshot(canvas({ outcomes: [outcome("o-1", 12)] }));
    expect(reactionForCanvasTransition(snapshot, snapshot)).toBeNull();
  });

  it("sparks when the workspace's first real score appears", () => {
    const before = canvasSnapshot(canvas({ outcomes: [] }));
    const after = canvasSnapshot(canvas({ outcomes: [outcome("o-1", 4)] }));
    expect(reactionForCanvasTransition(before, after)).toBe("spark");
  });

  it("settles when the first job map completes", () => {
    const before = canvasSnapshot(canvas({ steps: stepsForJob("job-1", 3) }));
    const after = canvasSnapshot(canvas({ steps: stepsForJob("job-1", 8) }));
    expect(reactionForCanvasTransition(before, after)).toBe("settle");
  });

  it("plays the map settlement when a first score and a first map land together", () => {
    const before = canvasSnapshot(canvas());
    const after = canvasSnapshot(
      canvas({ outcomes: [outcome("o-1", 12)], steps: stepsForJob("job-1", 8) }),
    );
    expect(reactionForCanvasTransition(before, after)).toBe("settle");
  });
});

describe("reactionForScoreSave", () => {
  it("hops when a save crosses above 10", () => {
    expect(reactionForScoreSave(9, 12)).toBe("hop");
  });

  it("does not hop when a save lands on exactly 10", () => {
    expect(reactionForScoreSave(9, 10)).toBeNull();
  });

  it("does not hop when the score stays served or falls back down", () => {
    expect(reactionForScoreSave(12, 12)).toBeNull();
    expect(reactionForScoreSave(12, 8)).toBeNull();
  });

  it("does nothing when the save produces no score", () => {
    expect(reactionForScoreSave(9, null)).toBeNull();
  });
});

describe("reaction controller", () => {
  it("holds one reaction at a time and exposes the latest", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeOdiReaction(listener);
    listener.mockClear();

    emitOdiReaction("spark");
    emitOdiReaction("hop");

    expect(getOdiReaction()?.kind).toBe("hop");
    expect(listener).toHaveBeenLastCalledWith(expect.objectContaining({ kind: "hop" }));

    unsubscribe();
    emitOdiReaction("settle");
    expect(listener).toHaveBeenCalledTimes(2);
  });
});