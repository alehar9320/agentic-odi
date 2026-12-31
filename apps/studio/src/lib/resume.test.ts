// Tests for the pure resume-target rules and the per-target dismissal set.
import { beforeEach, describe, expect, it } from "vitest";

import type { CanvasData, Evidence, Job, Outcome, Step } from "../types";
import {
  isResumeDismissed,
  readDismissedTargets,
  resolveResumeTarget,
  writeDismissedTarget,
  type ResumeInput,
} from "./resume";

function job(overrides: Partial<Job> = {}): Job {
  return { id: "JOB-1", name: "Reconcile the close", ...overrides };
}

function outcome(overrides: Partial<Outcome> = {}): Outcome {
  return {
    id: "O-1",
    job_id: "JOB-1",
    statement: "Minimize the time it takes to reconcile the close.",
    ...overrides,
  };
}

function evidence(overrides: Partial<Evidence> = {}): Evidence {
  return {
    id: "E-1",
    content: "The close always slips.",
    outcome_id: "O-1",
    ...overrides,
  };
}

function step(overrides: Partial<Step> = {}): Step {
  return {
    id: "S-1",
    job_id: "JOB-1",
    order: 1,
    stage: "define",
    ...overrides,
  };
}

function canvas(overrides: Partial<CanvasData> = {}): CanvasData {
  return {
    jobs: [job()],
    steps: [],
    outcomes: [outcome()],
    evidence: [],
    source: "local",
    ...overrides,
  };
}

function input(overrides: Partial<ResumeInput> = {}): ResumeInput {
  return {
    session: {
      schema_version: 1,
      job_id: null,
      step_id: null,
      outcome_id: "O-1",
    },
    conversationId: null,
    canvas: canvas(),
    ...overrides,
  };
}

const allStages = [
  "define",
  "locate",
  "prepare",
  "confirm",
  "execute",
  "monitor",
  "modify",
  "conclude",
];

describe("resolveResumeTarget", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("resolves nothing without a canvas or with an empty canvas", () => {
    expect(resolveResumeTarget({ ...input(), canvas: null })).toBeNull();
    expect(
      resolveResumeTarget({
        ...input(),
        canvas: canvas({ jobs: [], steps: [], outcomes: [], evidence: [] }),
      }),
    ).toBeNull();
  });

  it("hides a sample-only canvas", () => {
    const sample = canvas({
      jobs: [{ id: "SAMPLE-JOB", name: "Sample job" }],
      steps: [],
      outcomes: [
        { id: "SAMPLE-O1", job_id: "SAMPLE-JOB", statement: "Sample outcome" },
      ],
      evidence: [
        { id: "SAMPLE-E1", content: "Sample quote", outcome_id: "SAMPLE-O1" },
      ],
    });

    expect(resolveResumeTarget({ ...input(), canvas: sample })).toBeNull();
  });

  it("resolves a saved outcome and names the next gap", () => {
    const target = resolveResumeTarget(input());

    expect(target).not.toBeNull();
    expect(target?.kind).toBe("outcome");
    expect(target?.id).toBe("O-1");
    expect(target?.title).toBe(
      "Minimize the time it takes to reconcile the close.",
    );
    expect(target?.actionLabel).toBe("Continue — Reconcile the close");
    expect(target?.ownerPanel).toBe("landscape");
    expect(target?.nextLine).toBe("One outcome is saved but not scored yet.");
  });

  it("counts every unscored outcome in the saved job", () => {
    const target = resolveResumeTarget(
      input({
        canvas: canvas({
          outcomes: [
            outcome(),
            outcome({ id: "O-2", statement: "Find the cause of the delay." }),
          ],
        }),
      }),
    );

    expect(target?.nextLine).toBe("Two outcomes are saved but not scored yet.");
  });

  it("names a scored outcome that has no customer words", () => {
    const target = resolveResumeTarget(
      input({
        canvas: canvas({
          outcomes: [
            outcome({ id: "O-1", opportunity_score: 12 }),
            outcome({
              id: "O-2",
              statement: "Find the cause of the delay.",
              opportunity_score: 8,
            }),
          ],
          evidence: [evidence()],
        }),
      }),
    );

    expect(target?.nextLine).toBe(
      "One outcome has a score and no customer words behind it.",
    );
  });

  it("says the brief is next when all eight phases are mapped", () => {
    const target = resolveResumeTarget(
      input({
        canvas: canvas({
          outcomes: [
            outcome({ opportunity_score: 12 }),
            outcome({ id: "O-2", opportunity_score: 11 }),
          ],
          evidence: [evidence(), evidence({ id: "E-2", outcome_id: "O-2" })],
          steps: allStages.map((stage, index) =>
            step({ id: `S-${index + 1}`, order: index + 1, stage }),
          ),
        }),
      }),
    );

    expect(target?.nextLine).toBe(
      "All eight phases are mapped — the brief is next.",
    );
  });

  it("says nothing is waiting when every outcome is scored and backed", () => {
    const target = resolveResumeTarget(
      input({
        canvas: canvas({
          outcomes: [
            outcome({ id: "O-1", opportunity_score: 12 }),
            outcome({ id: "O-2", opportunity_score: 9 }),
          ],
          evidence: [evidence(), evidence({ id: "E-2", outcome_id: "O-2" })],
        }),
      }),
    );

    expect(target?.nextLine).toBe("Two outcomes scored. Nothing is waiting.");
  });

  it("falls back to the job when the saved outcome is gone", () => {
    const target = resolveResumeTarget(
      input({
        session: {
          schema_version: 1,
          job_id: "JOB-1",
          step_id: null,
          outcome_id: "O-GONE",
        },
      }),
    );

    expect(target?.kind).toBe("job");
    expect(target?.id).toBe("JOB-1");
    expect(target?.title).toBe("Reconcile the close");
    expect(target?.nextLine).toBe("One outcome is saved but not scored yet.");
  });

  it("never lets a sample outcome win over the person's job", () => {
    const target = resolveResumeTarget(
      input({
        session: {
          schema_version: 1,
          job_id: "JOB-1",
          step_id: null,
          outcome_id: "SAMPLE-O1",
        },
        canvas: canvas({
          outcomes: [
            outcome(),
            {
              id: "SAMPLE-O1",
              job_id: "SAMPLE-JOB",
              statement: "Sample outcome",
            },
          ],
        }),
      }),
    );

    expect(target?.kind).toBe("job");
    expect(target?.id).toBe("JOB-1");
  });

  it("resumes the last conversation when no subject resolves", () => {
    const target = resolveResumeTarget(
      input({
        session: {
          schema_version: 1,
          job_id: null,
          step_id: null,
          outcome_id: null,
        },
        conversationId: "conv-1",
      }),
    );

    expect(target?.kind).toBe("thread");
    expect(target?.id).toBe("conv-1");
    expect(target?.title).toBe("Your last conversation");
    expect(target?.actionLabel).toBe("Continue conversation");
    expect(target?.nextLine).toBe(
      "Continue the conversation where you left it.",
    );
  });

  it("hides when the saved subject is gone and there is no conversation", () => {
    expect(
      resolveResumeTarget(
        input({
          session: {
            schema_version: 1,
            job_id: null,
            step_id: null,
            outcome_id: "O-GONE",
          },
          conversationId: null,
        }),
      ),
    ).toBeNull();
  });

  it("describes a job with no outcomes instead of inventing a next step", () => {
    const target = resolveResumeTarget(
      input({
        session: {
          schema_version: 1,
          job_id: "JOB-1",
          step_id: null,
          outcome_id: null,
        },
        canvas: canvas({ outcomes: [], evidence: [] }),
      }),
    );

    expect(target?.kind).toBe("job");
    expect(target?.nextLine).toBe(
      "This job has no outcomes yet. Start with one.",
    );
  });
});

describe("resume dismissal storage", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("persists a dismissal and tolerates malformed storage", () => {
    localStorage.setItem("studio.resume.dismissed", "{not json");
    expect(readDismissedTargets()).toEqual([]);

    writeDismissedTarget("O-1");

    expect(readDismissedTargets()).toEqual(["O-1"]);
    expect(isResumeDismissed("O-1")).toBe(true);
    expect(isResumeDismissed("O-2")).toBe(false);
  });

  it("keeps only the most recent five targets", () => {
    for (const id of ["A", "B", "C", "D", "E", "F", "G"]) {
      writeDismissedTarget(id);
    }

    expect(readDismissedTargets()).toEqual(["G", "F", "E", "D", "C"]);
  });
});
