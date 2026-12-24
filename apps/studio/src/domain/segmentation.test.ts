/**
 * Replays the Python-generated segmentation fixture through the local port.
 *
 * The fixture is produced by `scripts/export_domain_fixtures.py segments` from
 * `OutcomeClusterStrategy.segment`, never typed by hand (#1087), and
 * `tests/scripts/test_export_domain_fixtures.py` fails when it drifts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  clusterStrategy,
  segmentVerdict,
  type JobLike,
  type OutcomeLike,
  type Segment,
  type StepLike,
} from "./segmentation";

interface Canvas {
  canvas: string;
  input: { jobs: JobLike[]; steps: StepLike[]; outcomes: OutcomeLike[] };
  expected: Segment[];
}

const fixture: Canvas[] = JSON.parse(
  readFileSync(
    join(process.cwd(), "..", "..", "packages/core/tests/fixtures/segments.json"),
    "utf8",
  ),
);

function canvas(name: string): Canvas {
  const found = fixture.find((entry) => entry.canvas === name);
  if (found === undefined) throw new Error(`no canvas ${name}`);
  return found;
}

describe("segmentation port", () => {
  for (const entry of fixture) {
    it(`clusters the ${entry.canvas} canvas like core`, () => {
      const segments = clusterStrategy(entry.input.jobs, entry.input.outcomes, {
        steps: entry.input.steps,
      });
      expect(segments).toEqual(entry.expected);
    });
  }

  it("reports no verdict for an empty or unscored group", () => {
    expect(segmentVerdict([])).toBeNull();
    expect(segmentVerdict(canvas("all_unscored").input.outcomes)).toBeNull();
  });

  it("reports underserved when any outcome clears the line", () => {
    expect(segmentVerdict(canvas("one_underserved").input.outcomes)).toBe("underserved");
  });
});
