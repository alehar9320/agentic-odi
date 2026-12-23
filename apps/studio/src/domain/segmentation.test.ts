/**
 * Replays the Python-generated segmentation fixture through the local port.
 *
 * The fixture is produced by `scripts/export_domain_fixtures.py segments` from
 * `ODIService.segment_market`, never typed by hand (#1087), and
 * `tests/scripts/test_export_domain_fixtures.py` fails when it drifts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Job, Outcome, Step } from "../types";
import { classifyOpportunity, clusterStrategy, segmentVerdict, unclusteredOutcomes } from "./segmentation";

interface CanvasStep {
  id: string;
  job_id: string;
  name: string;
  order: number;
}

interface CanvasOutcome {
  id: string;
  job_id: string;
  step_id: string | null;
  statement: string;
  importance: number | null;
  satisfaction: number | null;
  opportunity_score: number | null;
}

interface ExpectedSegment {
  id: string;
  job_id: string | null;
  name: string;
  people: string;
  people_inferred: boolean;
  basis: string;
  job_statement: string;
  outcome_ids: string[];
  verdict: string | null;
  rationale: string;
  confidence: number;
}

interface Canvas {
  canvas: string;
  jobs: Job[];
  steps: CanvasStep[];
  outcomes: CanvasOutcome[];
  expected: { segments: ExpectedSegment[]; unclustered: string[] };
}

// Vitest runs with the studio package as its working directory.
const fixture: { canvases: Canvas[] } = JSON.parse(
  readFileSync(join(process.cwd(), "..", "..", "packages/core/tests/fixtures/segments.json"), "utf8"),
);

describe.each(fixture.canvases.map((canvas) => [canvas.canvas, canvas] as const))(
  "canvas %s",
  (_name, canvas) => {
    const segments = clusterStrategy({
      jobs: canvas.jobs,
      steps: canvas.steps as Step[],
      outcomes: canvas.outcomes as Outcome[],
    });

    it("clusters the outcomes exactly as core does", () => {
      expect(segments).toEqual(canvas.expected.segments);
    });

    it("reports the outcomes that joined no segment", () => {
      expect(unclusteredOutcomes(segments, canvas.outcomes as Outcome[]).map((o) => o.id)).toEqual(
        canvas.expected.unclustered,
      );
    });
  },
);

describe("segmentVerdict", () => {
  it("has no verdict while any member is unscored", () => {
    expect(
      segmentVerdict([
        { id: "a", importance: 9, satisfaction: 2, opportunity_score: 16 },
        { id: "b" },
      ]),
    ).toBeNull();
    expect(segmentVerdict([])).toBeNull();
  });

  it("pins the underserved threshold at exactly 10", () => {
    expect(classifyOpportunity(10)).toBe("appropriate");
    expect(classifyOpportunity(10.5)).toBe("underserved");
    expect(classifyOpportunity(9.5)).toBe("overserved");
    expect(classifyOpportunity(null)).toBe("unscored");
  });

  it("calls a group other than underserved overserved only when satisfaction dominates", () => {
    expect(
      segmentVerdict([
        { id: "a", importance: 4, satisfaction: 7, opportunity_score: 4 },
        { id: "b", importance: 5, satisfaction: 8, opportunity_score: 5 },
      ]),
    ).toBe("overserved");
    expect(
      segmentVerdict([
        { id: "a", importance: 8, satisfaction: 7, opportunity_score: 9 },
        { id: "b", importance: 5, satisfaction: 8, opportunity_score: 5 },
      ]),
    ).toBe("appropriately_served");
  });
});
