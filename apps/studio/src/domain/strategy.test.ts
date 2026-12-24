import { describe, expect, it } from "vitest";

import strategyFixture from "../../../../packages/core/tests/fixtures/strategy.json";
import type { DomainJob, DomainOutcome, SegmentResult } from "./segmentation";
import { proposeStrategy, type StrategyResult } from "./strategy";

interface Canvas {
  canvas: string;
  segments: SegmentResult[];
  jobs: DomainJob[];
  outcomes: DomainOutcome[];
  expected: StrategyResult | null;
}

const canvases = (strategyFixture as { canvases: Canvas[] }).canvases;

describe("proposeStrategy matches the Python port on every canvas", () => {
  for (const canvas of canvases) {
    it(canvas.canvas, () => {
      const actual = proposeStrategy(canvas.segments, canvas.jobs, canvas.outcomes);
      expect(actual).toEqual(canvas.expected);
    });
  }

  it("recommends differentiated when an underserved segment sits on a served job", () => {
    const canvas = canvases.find((item) => item.canvas === "one_underserved")!;
    const strategy = proposeStrategy(canvas.segments, canvas.jobs, canvas.outcomes);
    expect(strategy?.kind).toBe("differentiated");
    expect(strategy?.rejected.map((entry) => entry.kind)).toEqual(["disruptive", "new_market"]);
  });

  it("recommends disruptive for an all-overserved canvas", () => {
    const canvas = canvases.find((item) => item.canvas === "all_overserved")!;
    const strategy = proposeStrategy(canvas.segments, canvas.jobs, canvas.outcomes);
    expect(strategy?.kind).toBe("disruptive");
  });

  it("returns null rather than inventing a bet when there is no evidence", () => {
    const empty = canvases.find((item) => item.canvas === "empty")!;
    expect(proposeStrategy(empty.segments, empty.jobs, empty.outcomes)).toBeNull();
  });
});
