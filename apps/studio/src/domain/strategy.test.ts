/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { clusterStrategy, type SegmentationJob, type SegmentationOutcome, type SegmentationStep } from "./segmentation";
import { proposeStrategy } from "./strategy";

interface CanvasCase {
  canvas: string;
  jobs: SegmentationJob[];
  steps: SegmentationStep[];
  outcomes: SegmentationOutcome[];
  people: string | null;
  expected: Record<string, unknown> | null;
}

// Written by `scripts/export_domain_fixtures.py strategy`; the port reproduces
// core's `propose_strategy` and neither side may type expected values by hand.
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
  readFileSync(resolve(FIXTURES, "strategy.json"), "utf-8"),
) as CanvasCase[];

const NOW = "2026-01-01T00:00:00Z";

function runCase(entry: CanvasCase): Record<string, unknown> | null {
  const segments = clusterStrategy(entry.jobs, entry.outcomes, {
    steps: entry.steps,
    people: entry.people,
    now: NOW,
  });
  const proposed = proposeStrategy(segments, entry.jobs, entry.outcomes, { now: NOW });
  if (proposed === null) {
    return null;
  }
  const record: Record<string, unknown> = { ...proposed };
  delete record.created_at;
  return record;
}

describe("strategy port", () => {
  it.each(cases.map((entry) => [entry.canvas, entry] as const))(
    "reproduces core on canvas %s",
    (_name, entry) => {
      expect(runCase(entry)).toEqual(entry.expected);
    },
  );

  it("names a path and records the two it rejected", () => {
    const mixed = cases.find((entry) => entry.canvas === "mixed_served_underserved");
    const proposed = mixed === null ? null : runCase(mixed);
    expect(proposed).not.toBeNull();
    expect(proposed!.kind).toBe("differentiated");
    expect(
      (proposed!.rejected as { kind: string }[]).map((rejected) => rejected.kind),
    ).toEqual(["disruptive", "new_market"]);
  });

  it("recommends nothing when no path has evidence", () => {
    for (const name of ["empty", "all_unscored"]) {
      const entry = cases.find((candidate) => candidate.canvas === name);
      expect(entry!.expected).toBeNull();
      expect(runCase(entry!)).toBeNull();
    }
  });

  it("chooses a disruptive bet for an overserved segment", () => {
    const overserved = cases.find((entry) => entry.canvas === "all_overserved");
    expect(runCase(overserved!)!.kind).toBe("disruptive");
  });
});
