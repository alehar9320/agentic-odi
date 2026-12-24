import { describe, expect, it } from "vitest";

import segmentsFixture from "../../../../packages/core/tests/fixtures/segments.json";
import {
  clusterStrategy,
  segmentVerdict,
  type DomainJob,
  type DomainOutcome,
  type DomainStep,
  type SegmentResult,
} from "./segmentation";

interface Canvas {
  canvas: string;
  people: string | null;
  jobs: DomainJob[];
  steps: DomainStep[];
  outcomes: DomainOutcome[];
  evidenced_outcome_ids: string[];
  expected: SegmentResult[];
}

const canvases = (segmentsFixture as { canvases: Canvas[] }).canvases;

describe("segmentVerdict", () => {
  it("returns null for an unscored outcome", () => {
    expect(
      segmentVerdict([
        { id: "a", job_id: "j", statement: "x", importance: 8, satisfaction: null },
      ]),
    ).toBeNull();
  });

  it("returns null for no outcomes", () => {
    expect(segmentVerdict([])).toBeNull();
  });

  it("treats any above-the-line outcome as underserved", () => {
    expect(
      segmentVerdict([
        { id: "a", job_id: "j", statement: "x", importance: 9, satisfaction: 2, opportunity_score: 16 },
        { id: "b", job_id: "j", statement: "y", importance: 6, satisfaction: 6, opportunity_score: 6 },
      ]),
    ).toBe("underserved");
  });
});

describe("clusterStrategy matches the Python port on every canvas", () => {
  for (const canvas of canvases) {
    it(canvas.canvas, () => {
      const actual = clusterStrategy(canvas.jobs, canvas.outcomes, {
        steps: canvas.steps,
        people: canvas.people,
        evidencedOutcomeIds: new Set(canvas.evidenced_outcome_ids),
      });
      expect(actual).toEqual(canvas.expected);
    });
  }

  it("never turns a group of one into a segment", () => {
    const multi = canvases.find((canvas) => canvas.canvas === "multi_step");
    const clustered = new Set(
      clusterStrategy(multi!.jobs, multi!.outcomes, {
        steps: multi!.steps,
        people: multi!.people,
        evidencedOutcomeIds: new Set(multi!.evidenced_outcome_ids),
      }).flatMap((segment) => segment.outcome_ids),
    );
    expect(clustered.has("o-file-speed")).toBe(false);
    expect(clustered.has("o-file-overall")).toBe(false);
  });
});
