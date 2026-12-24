import { describe, expect, it } from "vitest";

import { isUnderserved, opportunityScore } from "./odi";
import {
  SAMPLE_EVIDENCE,
  SAMPLE_EVIDENCE_ID,
  SAMPLE_EVIDENCE_IDS,
  SAMPLE_JOB,
  SAMPLE_JOB_ID,
  SAMPLE_OUTCOME_ID,
  SAMPLE_OUTCOME_IDS,
  SAMPLE_OUTCOMES,
  SAMPLE_READINGS,
  SAMPLE_STEP_ID,
  sampleCanvas,
  sampleRecordsForTour,
  scoreSampleOutcome,
} from "./sampleLoop";

describe("sample brief", () => {
  it("is the sample job, step, evidence, and three scored outcomes", () => {
    const canvas = sampleCanvas();

    expect(canvas.jobs.map((job) => job.id)).toEqual([SAMPLE_JOB_ID]);
    expect(canvas.steps.map((step) => step.id)).toEqual([SAMPLE_STEP_ID]);
    expect(canvas.evidence?.map((item) => item.id)).toEqual([...SAMPLE_EVIDENCE_IDS]);
    expect(canvas.outcomes.map((outcome) => outcome.id)).toEqual([...SAMPLE_OUTCOME_IDS]);
    // Bundled sample data, never the person's live canvas.
    expect(canvas.source).toBe("seed");
  });

  it("scores the sample outcome as underserved so the highlight has a reason", () => {
    const canvas = sampleCanvas();
    const landed = canvas.outcomes.find((outcome) => outcome.id === SAMPLE_OUTCOME_ID);

    expect(landed).toBeDefined();
    expect(landed?.opportunity_score).toBe(15);
    expect(isUnderserved(landed?.opportunity_score)).toBe(true);
  });

  it("names every record the tour made, for removal", () => {
    const records = sampleRecordsForTour();

    expect(records).toContainEqual({ kind: "evidence", id: SAMPLE_EVIDENCE_ID });
    expect(records).toContainEqual({ kind: "step", id: SAMPLE_STEP_ID });
    expect(records).toContainEqual({ kind: "job", id: SAMPLE_JOB_ID });
    expect(records.filter((record) => record.kind === "outcome")).toHaveLength(
      SAMPLE_OUTCOME_IDS.length,
    );
  });

  it("returns a fresh canvas each call so a scene cannot mutate the sample", () => {
    const first = sampleCanvas();
    first.jobs[0].name = "changed";

    expect(sampleCanvas().jobs[0].name).not.toBe("changed");
  });

  it("freezes the shared sample records so a scene cannot mutate them", () => {
    expect(Object.isFrozen(SAMPLE_JOB)).toBe(true);
    expect(Object.isFrozen(SAMPLE_EVIDENCE)).toBe(true);
    expect(Object.isFrozen(SAMPLE_OUTCOMES)).toBe(true);
    expect(Object.isFrozen(SAMPLE_OUTCOMES[0])).toBe(true);
    expect(Object.isFrozen(SAMPLE_READINGS)).toBe(true);
  });
});

describe("sample readings and scoring", () => {
  it("offers exactly three readings of the quote: the job, a workaround, a solution", () => {
    expect(SAMPLE_READINGS).toHaveLength(3);
    expect(SAMPLE_READINGS.map((option) => option.kind)).toEqual([
      "job",
      "workaround",
      "solution",
    ]);
    expect(SAMPLE_READINGS[0].text).toBe("Know which config is live before shipping.");
  });

  it("scores the outcome with the real formula, never a hard-coded number", () => {
    const scored = scoreSampleOutcome(9, 3);

    expect(scored.opportunity_score).toBe(opportunityScore(9, 3));
    expect(scored.opportunity_score).toBe(15);
    expect(scored.importance).toBe(9);
    expect(scored.satisfaction).toBe(3);
    // A different pair recomputes, so the number is derived rather than fixed.
    expect(scoreSampleOutcome(9, 9).opportunity_score).toBe(9);
  });

  it("keeps the comparisons scored by the same formula", () => {
    expect(SAMPLE_OUTCOMES.map((outcome) => outcome.opportunity_score)).toEqual([15, 10, 14]);
  });
});
