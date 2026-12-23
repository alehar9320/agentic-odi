/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  clusterStrategy,
  segmentVerdict,
  unclusteredOutcomes,
  type SegmentationJob,
  type SegmentationOutcome,
  type SegmentationStep,
} from "./segmentation";

interface CanvasCase {
  canvas: string;
  jobs: SegmentationJob[];
  steps: SegmentationStep[];
  outcomes: SegmentationOutcome[];
  people: string | null;
  expected: {
    verdict: string | null;
    segments: Record<string, unknown>[];
    unclustered: string[];
  };
}

// The fixture is the contract between the Python service and this port. It is
// written by `scripts/export_domain_fixtures.py segments`; neither side may
// re-derive its expected values.
const FIXTURES = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
  "packages",
  "core",
  "tests",
  "fixtures",
);

const cases: CanvasCase[] = JSON.parse(
  readFileSync(resolve(FIXTURES, "segments.json"), "utf-8"),
) as CanvasCase[];

/** The port stamps `created_at` from the supplied clock; the fixture omits it. */
const NOW = "2026-01-01T00:00:00Z";

function withoutCreatedAt(stream: { created_at: string }[]): Record<string, unknown>[] {
  return stream.map((segment) => {
    const record: Record<string, unknown> = { ...segment };
    delete record.created_at;
    return record;
  });
}

function runCase(entry: CanvasCase) {
  const segments = clusterStrategy(entry.jobs, entry.outcomes, {
    steps: entry.steps,
    people: entry.people,
    now: NOW,
  });
  return {
    verdict: segmentVerdict(entry.outcomes),
    segments: withoutCreatedAt(segments),
    unclustered: unclusteredOutcomes(segments, entry.outcomes).map((outcome) => outcome.id),
  };
}

describe("segmentation port", () => {
  it("pins every canvas the generator writes", () => {
    expect(cases.map((entry) => entry.canvas)).toEqual([
      "empty",
      "all_unscored",
      "one_underserved",
      "mixed_served_underserved",
      "all_overserved",
      "orphan_outcome",
      "multi_step_job",
    ]);
  });

  it.each(cases.map((entry) => [entry.canvas, entry] as const))(
    "reproduces core on canvas %s",
    (_name, entry) => {
      expect(runCase(entry)).toEqual(entry.expected);
    },
  );

  it("reports an unscored group as unclassifiable, never a guess", () => {
    const unscored = cases.find((entry) => entry.canvas === "all_unscored");
    expect(unscored).toBeDefined();
    expect(segmentVerdict(unscored!.outcomes)).toBeNull();
  });

  it("keeps a cluster of one out of the segments and in the unclustered list", () => {
    const multi = cases.find((entry) => entry.canvas === "multi_step_job");
    expect(multi!.expected.unclustered).toEqual(["o5"]);
  });
});
