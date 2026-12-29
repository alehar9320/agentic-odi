import { describe, expect, it } from "vitest";

import { SAMPLE_PARAPHRASES, SCENES } from "./content";

describe("the tour's scenes", () => {
  it("is exactly three scenes, in order: hear, score, place", () => {
    expect(SCENES.map((scene) => scene.id)).toEqual(["hear", "score", "place"]);
  });

  it("names and describes every scene", () => {
    for (const scene of SCENES) {
      expect(scene.label.trim()).not.toBe("");
      expect(scene.title.trim()).not.toBe("");
      expect(scene.lead.trim()).not.toBe("");
    }
  });
});

describe("the paraphrases scene one offers", () => {
  it("offers one job statement, one workaround, and one solution", () => {
    expect(SAMPLE_PARAPHRASES.map((entry) => entry.verdict).sort()).toEqual([
      "job",
      "solution",
      "workaround",
    ]);
  });

  it("refuses the workaround and the solution by name, and never the job", () => {
    for (const entry of SAMPLE_PARAPHRASES) {
      if (entry.verdict === "job") {
        expect(entry.refusal).toBe("");
      } else {
        expect(entry.refusal).toMatch(entry.verdict === "workaround" ? /workaround/i : /solution/i);
      }
    }
  });
});
