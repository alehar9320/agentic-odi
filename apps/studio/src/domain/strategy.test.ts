/**
 * Replays the Python-generated strategy fixture through the local port.
 *
 * The fixture is produced by `scripts/export_domain_fixtures.py strategy` from
 * `propose_strategy`, never typed by hand (#1087), and
 * `tests/scripts/test_export_domain_fixtures.py` fails when it drifts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { clusterStrategy, type JobLike, type OutcomeLike, type StepLike } from "./segmentation";
import { proposeStrategy, type Strategy } from "./strategy";

interface Canvas {
  canvas: string;
  input: { jobs: JobLike[]; steps: StepLike[]; outcomes: OutcomeLike[] };
  expected: Strategy | null;
}

const fixture: Canvas[] = JSON.parse(
  readFileSync(
    join(process.cwd(), "..", "..", "packages/core/tests/fixtures/strategy.json"),
    "utf8",
  ),
);

describe("strategy port", () => {
  for (const entry of fixture) {
    it(`proposes the ${entry.canvas} strategy like core`, () => {
      const segments = clusterStrategy(entry.input.jobs, entry.input.outcomes, {
        steps: entry.input.steps,
      });
      const strategy = proposeStrategy(segments, entry.input.jobs, entry.input.outcomes);
      expect(strategy).toEqual(entry.expected);
    });
  }

  it("covers every strategic path", () => {
    const kinds = fixture
      .map((entry) => entry.expected?.kind)
      .filter((kind): kind is Strategy["kind"] => kind !== undefined);
    expect(new Set(kinds)).toEqual(new Set(["differentiated", "disruptive", "new_market"]));
  });
});
