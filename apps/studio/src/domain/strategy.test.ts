/**
 * Replays the Python-generated strategy fixture through the local port.
 *
 * The fixture is produced by `scripts/export_domain_fixtures.py strategy` from
 * `ODIService.propose_strategy`, never typed by hand (#1087), and
 * `tests/scripts/test_export_domain_fixtures.py` fails when it drifts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Job, Outcome, Step } from "../types";
import { clusterStrategy } from "./segmentation";
import { proposeStrategy } from "./strategy";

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

interface Canvas {
  canvas: string;
  jobs: Job[];
  steps: CanvasStep[];
  outcomes: CanvasOutcome[];
  expected: { strategy: Record<string, unknown> | null };
}

// Vitest runs with the studio package as its working directory.
const fixture: { canvases: Canvas[] } = JSON.parse(
  readFileSync(join(process.cwd(), "..", "..", "packages/core/tests/fixtures/strategy.json"), "utf8"),
);

describe.each(fixture.canvases.map((canvas) => [canvas.canvas, canvas] as const))(
  "canvas %s",
  (_name, canvas) => {
    const jobs = canvas.jobs;
    const outcomes = canvas.outcomes as Outcome[];
    const segments = clusterStrategy({ jobs, steps: canvas.steps as Step[], outcomes });

    it("proposes the same path, with the same rejections, as core", () => {
      expect(proposeStrategy(segments, jobs, outcomes)).toEqual(canvas.expected.strategy);
    });
  },
);

describe("proposeStrategy", () => {
  it("recommends nothing when there is no evidence at all", () => {
    expect(proposeStrategy([], [], [])).toBeNull();
  });

  it("refuses a bet built on one outcome of one job", () => {
    const jobs: Job[] = [{ id: "job-1", name: "Renewals", description: "Renew it" }];
    const outcomes: Outcome[] = [
      { id: "out-1", job_id: "job-1", statement: "Minimize the renewal time", importance: 9, satisfaction: 1, opportunity_score: 17 },
    ];
    const segments = clusterStrategy({ jobs, steps: [], outcomes });

    expect(segments).toEqual([]);
    expect(proposeStrategy(segments, jobs, outcomes)).toBeNull();
  });
});
