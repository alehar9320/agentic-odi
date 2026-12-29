import { describe, expect, it } from "vitest";

import { proofTrail, type ProofBeatId } from "./proofTrail";
import type { CanvasData, Outcome } from "../types";

function makeCanvas(overrides: Partial<CanvasData> = {}): CanvasData {
  return {
    jobs: [{ id: "JOB-1", name: "Minimize reconciliation lag" }],
    steps: [],
    outcomes: [],
    source: "mcp",
    ...overrides,
  };
}

function outcome(
  overrides: Partial<Outcome> & { id?: string; job_id?: string },
): Outcome {
  return {
    id: overrides.id ?? "OUT-1",
    job_id: overrides.job_id ?? "JOB-1",
    statement: overrides.statement ?? "Cut the reconciliation lag",
    importance: overrides.importance ?? null,
    satisfaction: overrides.satisfaction ?? null,
    opportunity_score: overrides.opportunity_score ?? null,
  };
}

function doneFlags(trail: NonNullable<ReturnType<typeof proofTrail>>): boolean[] {
  return trail.beats.map((beat) => beat.done);
}

describe("proofTrail", () => {
  it("returns null when there is no canvas", () => {
    expect(proofTrail({ canvas: null, brief: null })).toBeNull();
  });

  it("returns null when there is no job to attribute progress to", () => {
    expect(
      proofTrail({ canvas: makeCanvas({ jobs: [], outcomes: [] }), brief: null }),
    ).toBeNull();
  });

  it("shows nothing done on an empty job and points at the first beat", () => {
    const trail = proofTrail({ canvas: makeCanvas(), brief: null })!;
    expect(doneFlags(trail)).toEqual([false, false, false, false]);
    expect(trail.current?.id).toBe("words");
    expect(trail.countLine).toBe("0 of 4 beats have records");
    expect(trail.nextMove?.beat).toBe("words");
  });

  it("marks the words beat when evidence is linked to an outcome of the job", () => {
    const trail = proofTrail({
      canvas: makeCanvas({
        outcomes: [outcome({ id: "OUT-1" })],
        evidence: [{ id: "EV-1", outcome_id: "OUT-1", content: "customers lag" }],
      }),
      brief: null,
    })!;
    expect(doneFlags(trail)).toEqual([true, true, false, false]);
    // A scored outcome would also complete the brief beat, so with none the
    // current beat is the scored one.
    expect(trail.current?.id).toBe("scored");
    expect(trail.countLine).toBe("2 of 4 beats have records");
  });

  it("does not count evidence linked to another job's outcome", () => {
    const trail = proofTrail({
      canvas: makeCanvas({
        outcomes: [outcome({ id: "OUT-1" })],
        evidence: [{ id: "EV-1", outcome_id: "OUT-2", content: "lag" }],
      }),
      brief: null,
    })!;
    expect(doneFlags(trail)).toEqual([false, true, false, false]);
    expect(trail.current?.id).toBe("words");
  });

  it("progresses words → outcomes → scored → brief", () => {
    const unscored = proofTrail({
      canvas: makeCanvas({ outcomes: [outcome({ id: "OUT-1", opportunity_score: null })] }),
      brief: null,
    })!;
    expect(doneFlags(unscored)).toEqual([false, true, false, false]);
    expect(unscored.current?.id).toBe("words");

    const withEvidence = proofTrail({
      canvas: makeCanvas({
        outcomes: [outcome({ id: "OUT-1", opportunity_score: null })],
        evidence: [{ id: "EV-1", outcome_id: "OUT-1", content: "lag" }],
      }),
      brief: null,
    })!;
    expect(doneFlags(withEvidence)).toEqual([true, true, false, false]);
    expect(withEvidence.current?.id).toBe("scored");
    expect(withEvidence.nextMove?.label).toBe("1 outcome has no score yet — open Where to focus");
    expect(withEvidence.nextMove?.panel).toBe("landscape");

    const scored = proofTrail({
      canvas: makeCanvas({
        outcomes: [outcome({ id: "OUT-1", opportunity_score: 14.2 })],
        evidence: [{ id: "EV-1", outcome_id: "OUT-1", content: "lag" }],
      }),
      brief: null,
    })!;
    expect(doneFlags(scored)).toEqual([true, true, true, true]);
    expect(scored.current).toBeNull();
    expect(scored.nextMove).toBeNull();
    expect(scored.countLine).toBe("4 of 4 beats have records");
  });

  it("counts a real zero score as scored", () => {
    const trail = proofTrail({
      canvas: makeCanvas({
        outcomes: [outcome({ id: "OUT-1", opportunity_score: 0 })],
        evidence: [{ id: "EV-1", outcome_id: "OUT-1", content: "lag" }],
      }),
      brief: null,
    })!;
    expect(trail.beats[2].done).toBe(true);
    expect(trail.beats[3].done).toBe(true);
  });

  it("treats a sample canvas as sample and counts no rows as the person's progress", () => {
    const trail = proofTrail({
      canvas: makeCanvas({
        source: "seed",
        outcomes: [outcome({ id: "OUT-1", opportunity_score: 12 })],
        evidence: [{ id: "EV-1", outcome_id: "OUT-1", content: "lag" }],
      }),
      brief: null,
    })!;
    expect(trail.sample).toBe(true);
    expect(doneFlags(trail)).toEqual([false, false, false, false]);
    expect(trail.current?.id).toBe("words");
  });

  it("labels each beat once, in order", () => {
    const trail = proofTrail({ canvas: makeCanvas(), brief: null })!;
    expect(trail.beats.map((beat) => beat.id)).toEqual<ProofBeatId[]>([
      "words",
      "outcomes",
      "scored",
      "brief",
    ]);
    for (const beat of trail.beats) {
      expect(beat.label.length).toBeGreaterThan(0);
    }
  });

  it("names the job it read", () => {
    const trail = proofTrail({
      canvas: makeCanvas({ jobs: [{ id: "JOB-1", name: "Cut the lag" }] }),
      brief: null,
    })!;
    expect(trail.jobId).toBe("JOB-1");
    expect(trail.jobName).toBe("Cut the lag");
  });
});
