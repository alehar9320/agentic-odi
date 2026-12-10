import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { CanvasData } from "../types";
import {
  buildJourneyState,
  detectJourneyStage,
  suggestCompletion,
  type AutocompleteSuggestion,
  type JourneyState,
} from "./autocomplete";

interface GoldenCase {
  name: string;
  state: JourneyState | null;
  draft: string;
  expected: AutocompleteSuggestion | null;
}

const GOLDEN_PATH = join(
  process.cwd(),
  "../../packages/core/tests/fixtures/autocomplete_golden.json",
);
const GOLDEN_CASES = JSON.parse(readFileSync(GOLDEN_PATH, "utf8")) as GoldenCase[];

describe("autocomplete golden fixture", () => {
  it.each(GOLDEN_CASES)("$name", ({ state, draft, expected }) => {
    expect(suggestCompletion(draft, state)).toEqual(expected);
  });
});

describe("buildJourneyState", () => {
  it("returns null when canvas is null", () => {
    expect(buildJourneyState(null)).toBeNull();
  });

  it("extracts counts, names, and underserved (> 10) from canvas", () => {
    const canvas: CanvasData = {
      source: "mcp",
      jobs: [{ id: "j1", name: "Onboard a customer" }],
      steps: [],
      outcomes: [
        { id: "o1", statement: "Minimize time to value", opportunity_score: 14 },
        { id: "o2", statement: "Minimize setup errors", opportunity_score: 10 },
        { id: "o3", statement: "Increase clarity", opportunity_score: null },
      ],
      evidence: [{ id: "e1" }],
    };

    const state = buildJourneyState(canvas);
    expect(state).toEqual({
      jobCount: 1,
      outcomeCount: 3,
      scoredOutcomeCount: 2,
      underservedCount: 1,
      evidenceCount: 1,
      jobNames: ["Onboard a customer"],
      outcomeStatements: [
        "Minimize time to value",
        "Minimize setup errors",
        "Increase clarity",
      ],
    });
    expect(detectJourneyStage(state!)).toBe("unscored_outcomes");
  });
});
