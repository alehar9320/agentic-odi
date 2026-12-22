import { describe, expect, it } from "vitest";

import type { CanvasData } from "../types";
import { buildDecisionBrief } from "./brief";
import { isSimulatedCanvas } from "./canvasProvenance";
import { opportunityScore } from "./odi";
import {
  STARTER_CANVAS_GENERATED_AT,
  STARTER_STEP_STAGES,
  addStarterOutcome,
  addStarterStep,
  canLoadStarterCanvas,
  isStarterCanvas,
  isStarterCanvasFor,
  promoteStarterEvidence,
  removeStarterRecord,
  resolveStarterCanvas,
  starterCanvasFor,
  starterCanvases,
  starterRecordIdsFor,
  updateStarterJob,
  updateStarterOutcome,
  updateStarterStep,
} from "./starterCanvases";
import { STARTER_REFERENCES } from "./starterReferences";

const ODI_STATEMENT =
  /^Minimize the (time it takes to|likelihood of) .+\b(across|after|as|at|before|between|by|during|in|inside|on|once|when|while|without)\b .+$/;

describe("starter canvases", () => {
  it("builds one canvas for every curated reference", () => {
    expect(starterCanvases()).toHaveLength(STARTER_REFERENCES.length);
    for (const reference of STARTER_REFERENCES) {
      expect(starterCanvasFor(reference.id), reference.id).not.toBeNull();
    }
  });

  it("returns null for a reference this build does not know", () => {
    expect(starterCanvasFor("REF-not-a-reference")).toBeNull();
    expect(starterRecordIdsFor("REF-not-a-reference")).toEqual([]);
  });

  it("gives each canvas one job and the eight Universal Job Map steps, in order", () => {
    for (const reference of STARTER_REFERENCES) {
      const canvas = starterCanvasFor(reference.id) as CanvasData;
      expect(canvas.jobs, reference.id).toHaveLength(1);
      expect(canvas.jobs[0].id).toBe(`${reference.id}-JOB`);
      expect(canvas.steps).toHaveLength(STARTER_STEP_STAGES.length);
      expect(canvas.steps.map((step) => step.order)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      expect(canvas.steps.map((step) => step.id)).toEqual(
        STARTER_STEP_STAGES.map((_, index) => `${reference.id}-STP-${index + 1}`),
      );
      expect(canvas.steps.every((step) => step.job_id === canvas.jobs[0].id)).toBe(true);
    }
  });

  it("writes six to eight outcomes per job, each a valid ODI statement", () => {
    for (const reference of STARTER_REFERENCES) {
      const canvas = starterCanvasFor(reference.id) as CanvasData;
      expect(canvas.outcomes.length, reference.id).toBeGreaterThanOrEqual(6);
      expect(canvas.outcomes.length).toBeLessThanOrEqual(8);
      for (const outcome of canvas.outcomes) {
        expect(outcome.statement, outcome.id).toMatch(ODI_STATEMENT);
        expect(outcome.job_id).toBe(canvas.jobs[0].id);
        expect(outcome.opportunity_score).toBe(
          opportunityScore(outcome.importance ?? 0, outcome.satisfaction ?? 0),
        );
      }
    }
  });

  it("gives every canvas an underserved, a served and an over-served outcome", () => {
    for (const reference of STARTER_REFERENCES) {
      const canvas = starterCanvasFor(reference.id) as CanvasData;
      const scores = canvas.outcomes.map((outcome) => outcome.opportunity_score ?? 0);
      expect(scores.some((score) => score > 10), reference.id).toBe(true);
      expect(scores.some((score) => score === 10)).toBe(true);
      expect(scores.some((score) => score < 10)).toBe(true);
    }
  });

  it("marks every canvas as seed data with starter provenance", () => {
    for (const reference of STARTER_REFERENCES) {
      const canvas = starterCanvasFor(reference.id) as CanvasData;
      expect(canvas.source).toBe("seed");
      expect(canvas.provenance?.kind).toBe("seed");
      expect(canvas.provenance?.reason).toBe("starter_reference");
      expect(canvas.provenance?.generated_at).toBe(STARTER_CANVAS_GENERATED_AT);
      expect(canvas.provenance?.record_counts).toEqual({
        jobs: canvas.jobs.length,
        steps: canvas.steps.length,
        outcomes: canvas.outcomes.length,
        evidence: canvas.evidence?.length ?? 0,
      });
      expect(isSimulatedCanvas(canvas)).toBe(true);
    }
  });

  it("keeps the evidence to published RFS context, never a customer quote", () => {
    for (const reference of STARTER_REFERENCES) {
      const canvas = starterCanvasFor(reference.id) as CanvasData;
      const evidence = canvas.evidence ?? [];
      expect(evidence.length).toBeGreaterThanOrEqual(2);
      expect(evidence.length).toBeLessThanOrEqual(3);
      for (const row of evidence) {
        expect(row.source_kind).toBe("demo");
        expect(row.source_name).toBe(`YC RFS (${reference.source.batch})`);
        expect(row.url).toBe(reference.source.url);
        expect(row.content).toContain("not a customer quote");
      }
    }
  });

  it("is deterministic across calls", () => {
    for (const reference of STARTER_REFERENCES) {
      expect(starterCanvasFor(reference.id)).toEqual(starterCanvasFor(reference.id));
    }
  });

  it("keeps starter rows out of a decision brief", () => {
    for (const reference of STARTER_REFERENCES) {
      const canvas = starterCanvasFor(reference.id) as CanvasData;
      const brief = buildDecisionBrief({
        canvas,
        brief: null,
        theses: [],
        presets: [],
        generatedAt: new Date(STARTER_CANVAS_GENERATED_AT),
      });
      expect(brief.provenance.sample, reference.id).toBe(true);
      expect(brief.provenance.counted_rows.outcomes).toBe(0);
      expect(brief.provenance.counted_rows.evidence).toBe(0);
      expect(brief.provenance.excluded_sample_rows.outcomes).toBe(canvas.outcomes.length);
      expect(brief.opportunities).toEqual([]);
    }
  });

  it("lists the record ids the canvas would write", () => {
    for (const reference of STARTER_REFERENCES) {
      const canvas = starterCanvasFor(reference.id) as CanvasData;
      const records = starterRecordIdsFor(reference.id);
      const ids = records.map((record) => record.id);
      expect(ids).toEqual([
        ...(canvas.evidence ?? []).map((row) => row.id),
        ...canvas.outcomes.map((row) => row.id),
        ...canvas.steps.map((row) => row.id),
        ...canvas.jobs.map((row) => row.id),
      ]);
      expect(new Set(ids).size).toBe(ids.length);
    }
  });

  it("loads over nothing, but never over a canvas holding the person's own jobs", () => {
    const reference = STARTER_REFERENCES[0];
    const starter = starterCanvasFor(reference.id) as CanvasData;
    expect(canLoadStarterCanvas(null)).toBe(true);
    expect(canLoadStarterCanvas(undefined)).toBe(true);
    expect(canLoadStarterCanvas(starter)).toBe(true);
    expect(
      canLoadStarterCanvas({ ...starter, jobs: [], steps: [], outcomes: [], evidence: [] }),
    ).toBe(true);
    expect(
      canLoadStarterCanvas({
        ...starter,
        source: "local",
        provenance: { ...starter.provenance!, kind: "live", reason: "local" },
      }),
    ).toBe(false);
    expect(canLoadStarterCanvas({ ...starter, source: "mcp", provenance: undefined })).toBe(false);
    expect(
      canLoadStarterCanvas({
        jobs: [],
        steps: [],
        outcomes: [],
        evidence: [
          {
            id: "EV-USER-1",
            name: "Unlinked user quote",
            content: "Kept after deleting the last job",
            job_id: null,
          },
        ],
        source: "browser",
        provenance: {
          kind: "live",
          reason: "local_store",
          generated_at: STARTER_CANVAS_GENERATED_AT,
          record_counts: { jobs: 0, steps: 0, outcomes: 0, evidence: 1 },
        },
      }),
    ).toBe(false);
    expect(
      canLoadStarterCanvas({
        jobs: [],
        steps: [],
        outcomes: [{ id: "O-USER-1", statement: "User outcome" }],
        evidence: [],
        source: "browser",
        provenance: {
          kind: "live",
          reason: "local_store",
          generated_at: STARTER_CANVAS_GENERATED_AT,
          record_counts: { jobs: 0, steps: 0, outcomes: 1, evidence: 0 },
        },
      }),
    ).toBe(false);
  });

  it("identifies starter canvases and resolves them only when no user jobs exist", () => {
    const reference = STARTER_REFERENCES[0];
    const otherReference = STARTER_REFERENCES[1];
    const starter = starterCanvasFor(reference.id) as CanvasData;
    const emptyLive: CanvasData = {
      jobs: [],
      steps: [],
      outcomes: [],
      evidence: [],
      source: "browser",
      provenance: {
        kind: "empty",
        reason: "local_store_empty",
        generated_at: STARTER_CANVAS_GENERATED_AT,
        record_counts: { jobs: 0, steps: 0, outcomes: 0, evidence: 0 },
      },
    };
    const userLive: CanvasData = {
      ...starter,
      jobs: [{ id: "JOB-USER-1", name: "User job" }],
      source: "mcp",
      provenance: {
        kind: "live",
        reason: "mcp",
        generated_at: STARTER_CANVAS_GENERATED_AT,
        record_counts: {
          jobs: 1,
          steps: starter.steps.length,
          outcomes: starter.outcomes.length,
          evidence: starter.evidence?.length ?? 0,
        },
      },
    };

    expect(isStarterCanvas(starter)).toBe(true);
    expect(isStarterCanvasFor(starter, reference.id)).toBe(true);
    expect(isStarterCanvasFor(starter, otherReference.id)).toBe(false);
    expect(
      isStarterCanvas({
        ...starter,
        provenance: {
          kind: "seed",
          reason: "demo",
          generated_at: STARTER_CANVAS_GENERATED_AT,
          record_counts: starter.provenance!.record_counts,
        },
      }),
    ).toBe(false);
    expect(isStarterCanvas(userLive)).toBe(false);
    expect(resolveStarterCanvas(emptyLive, reference.id)).toEqual(starter);
    expect(resolveStarterCanvas(userLive, reference.id)).toBe(userLive);
    expect(resolveStarterCanvas(emptyLive, "REF-unknown")).toBe(emptyLive);

    const modified = removeStarterRecord(starter, "outcome", starter.outcomes[0].id!);
    expect(resolveStarterCanvas(emptyLive, reference.id, modified)).toBe(modified);
    expect(resolveStarterCanvas(emptyLive, otherReference.id, modified)).toEqual(
      starterCanvasFor(otherReference.id),
    );
  });

  it("removes starter records in memory and updates provenance counts", () => {
    const reference = STARTER_REFERENCES[0];
    const starter = starterCanvasFor(reference.id) as CanvasData;
    const withoutEvidence = removeStarterRecord(starter, "evidence", starter.evidence![0].id);
    expect(withoutEvidence.evidence).toHaveLength((starter.evidence?.length ?? 0) - 1);
    expect(withoutEvidence.provenance?.record_counts?.evidence).toBe(withoutEvidence.evidence?.length);

    const withoutJob = removeStarterRecord(withoutEvidence, "job", starter.jobs[0].id);
    expect(withoutJob.jobs).toEqual([]);
    expect(withoutJob.steps).toEqual([]);
    expect(withoutJob.outcomes).toEqual([]);
    expect(withoutJob.evidence).toEqual([]);
    expect(isStarterCanvasFor(withoutJob, reference.id)).toBe(true);
  });

  it("mutates starter records in memory while preserving seed provenance", () => {
    const reference = STARTER_REFERENCES[0];
    const starter = starterCanvasFor(reference.id) as CanvasData;
    const jobId = starter.jobs[0].id;
    const stepId = starter.steps[0].id!;
    const outcomeId = starter.outcomes[0].id!;
    const evidenceId = starter.evidence![0].id;

    const jobUpdated = updateStarterJob(starter, jobId, { name: "Renamed starter job" })!;
    expect(jobUpdated.jobs[0].name).toBe("Renamed starter job");
    expect(jobUpdated.source).toBe("seed");
    expect(jobUpdated.provenance?.reason).toBe("starter_reference");

    const stepAdded = addStarterStep(jobUpdated, { job_id: jobId, name: "Extra step", order: 9 })!;
    expect(stepAdded.steps).toHaveLength(starter.steps.length + 1);
    expect(stepAdded.provenance?.record_counts.steps).toBe(starter.steps.length + 1);

    const stepUpdated = updateStarterStep(stepAdded, stepId, { name: "Edited step", order: 10 })!;
    expect(stepUpdated.steps.find((step) => step.id === stepId)?.name).toBe("Edited step");
    expect(stepUpdated.steps.at(-1)?.id).toBe(stepId);

    const outcomeAdded = addStarterOutcome(stepUpdated, {
      job_id: jobId,
      statement: "Minimize the time to review when urgent",
      importance: 9,
      satisfaction: 3,
    })!;
    expect(outcomeAdded.outcome.opportunity_score).toBe(15);
    expect(outcomeAdded.canvas.outcomes).toHaveLength(starter.outcomes.length + 1);
    expect(outcomeAdded.canvas.provenance?.record_counts.outcomes).toBe(starter.outcomes.length + 1);

    const outcomeUpdated = updateStarterOutcome(outcomeAdded.canvas, outcomeId, {
      importance: 7,
      satisfaction: 5,
    })!;
    expect(outcomeUpdated.outcome.opportunity_score).toBe(9);

    const promoted = promoteStarterEvidence(outcomeUpdated.canvas, evidenceId, {
      target: "outcome",
      job_id: jobId,
      statement: "Promoted outcome",
      importance: 8,
      satisfaction: 4,
    })!;
    expect(promoted.outcomes).toHaveLength(outcomeUpdated.canvas.outcomes.length + 1);
    expect(promoted.source).toBe("seed");
  });
});
