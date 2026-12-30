import { describe, expect, it, vi } from "vitest";

import { opportunityScore } from "../../lib/odi";
import type { AuthSession } from "../auth/session";
import { StorageFullError } from "../errors";
import { MemoryLocalStore } from "../store/memoryStore";
import { LocalDataService } from "./localDataService";
import { LocalSignalService } from "./localSignalService";

function fixedSession(actorId: string): AuthSession {
  return {
    kind: "local-anonymous",
    workspaceId: async () => "ws-test",
    actor: async () => ({ id: actorId, displayName: actorId }),
    headers: () => ({}),
  };
}

function makeStore() {
  return new MemoryLocalStore();
}

describe("opportunity score", () => {
  it("scores importance plus the gap to satisfaction", () => {
    expect(opportunityScore(8, 3)).toBe(13);
    expect(opportunityScore(3, 8)).toBe(3);
    expect(opportunityScore(5, 5)).toBe(5);
  });
});

describe("LocalDataService canvas", () => {
  it("returns an empty canvas whose source names the browser", async () => {
    const store = makeStore();
    const service = new LocalDataService(store);
    const canvas = await service.fetchCanvas();
    expect(canvas.source).toBe("browser");
    expect(canvas.jobs).toEqual([]);
    expect(canvas.steps).toEqual([]);
    expect(canvas.outcomes).toEqual([]);
    expect(canvas.provenance?.kind).toBe("empty");
    expect(canvas.provenance?.reason).toBe("local_store_empty");
  });

  it("creates jobs and steps in insertion order", async () => {
    const store = makeStore();
    const service = new LocalDataService(store);
    const jobA = await service.createJob({ name: "Job A" });
    const jobB = await service.createJob({ name: "Job B" });
    const step1 = await service.addStep({
      job_id: jobA.id,
      name: "Step 1",
      order: 1,
    });
    const step0 = await service.addStep({
      job_id: jobA.id,
      name: "Step 0",
      order: 0,
    });

    const canvas = await service.fetchCanvas();
    expect(canvas.jobs.map((j) => j.id)).toEqual([jobA.id, jobB.id]);
    expect(canvas.steps.map((s) => s.id)).toEqual([step0.id, step1.id]);
  });
});

describe("job CRUD", () => {
  it("validates job names", async () => {
    const store = makeStore();
    const service = new LocalDataService(store);
    await expect(service.createJob({ name: "   " })).rejects.toThrow();
  });

  it("massages conversational job names into the Job-to-be-Done format", async () => {
    const service = new LocalDataService(makeStore());
    const job = await service.createJob({
      name: "I need to reconcile supplier invoices before the close",
    });
    expect(job.name).toBe("Reconcile supplier invoices before the close");

    const updated = await service.updateJob(job.id, {
      name: "We really want to ship a hotfix without breaking the rollout",
    });
    expect(updated.name).toBe("Ship a hotfix without breaking the rollout");
  });

  it("updates and deletes a job", async () => {
    const store = makeStore();
    const service = new LocalDataService(store);
    const job = await service.createJob({ name: "Original" });
    const updated = await service.updateJob(job.id, { name: "Renamed" });
    expect(updated.name).toBe("Renamed");
    await expect(service.deleteJob(job.id)).resolves.toEqual({ deleted: job.id });
    const canvas = await service.fetchCanvas();
    expect(canvas.jobs.find((j) => j.id === job.id)).toBeUndefined();
  });

  it("keeps the step an outcome hangs off, so sample cleanup can see a foreign child", async () => {
    const service = new LocalDataService(makeStore());
    const job = await service.createJob({ name: "Job" });
    const step = await service.addStep({ job_id: job.id, name: "Step", order: 1 });
    const outcome = await service.addOutcome({
      job_id: job.id,
      step_id: step.id,
      statement: "Outcome",
      importance: 5,
      satisfaction: 5,
    });

    const canvas = await service.fetchCanvas();

    expect(canvas.outcomes.find((item) => item.id === outcome.id)?.step_id).toBe(step.id);
  });
});

describe("outcome scoring and cascades", () => {
  it("computes opportunity score on create and update", async () => {
    const store = makeStore();
    const service = new LocalDataService(store);
    const job = await service.createJob({ name: "Job" });
    const outcome = await service.addOutcome({
      job_id: job.id,
      statement: "Reduce setup time",
      importance: 8,
      satisfaction: 3,
    });
    expect(outcome.opportunity_score).toBe(13);

    const updated = await service.updateOutcome(outcome.id as string, {
      satisfaction: 9,
    });
    expect(updated.opportunity_score).toBe(8);
  });

  it("cascades outcomes when a job is deleted", async () => {
    const store = makeStore();
    const service = new LocalDataService(store);
    const job = await service.createJob({ name: "Job" });
    await service.addOutcome({
      job_id: job.id,
      statement: "Outcome",
      importance: 5,
      satisfaction: 5,
    });
    await service.deleteJob(job.id);
    const canvas = await service.fetchCanvas();
    expect(canvas.outcomes).toEqual([]);
  });
});

describe("evidence", () => {
  it("stores a capture and returns it on the canvas", async () => {
    const store = makeStore();
    const service = new LocalDataService(store);
    const job = await service.createJob({ name: "Job" });
    const record = await service.addEvidence({
      source_name: "Support inbox",
      name: "Call notes",
      content: "They churn on deploy time",
      job_id: job.id,
    });

    expect(record.name).toBe("Call notes");
    expect(record.job_id).toBe(job.id);

    const canvas = await service.fetchCanvas();
    expect(canvas.evidence?.map((item) => item.id)).toEqual([record.id]);
    expect(canvas.provenance?.record_counts?.evidence).toBe(1);
  });

  it("rejects a capture with a blank name", async () => {
    const service = new LocalDataService(makeStore());
    await expect(
      service.addEvidence({ name: "  ", content: "x" }),
    ).rejects.toThrow();
  });

  it("rejects a capture for a job that does not exist", async () => {
    const service = new LocalDataService(makeStore());
    await expect(
      service.addEvidence({ name: "Call notes", content: "x", job_id: "j-missing" }),
    ).rejects.toThrow();
  });

  it("deletes a capture and forgets it on the canvas", async () => {
    const service = new LocalDataService(makeStore());
    const record = await service.addEvidence({ name: "Call notes", content: "x" });
    await service.deleteEvidence(record.id);
    const canvas = await service.fetchCanvas();
    expect(canvas.evidence).toEqual([]);
  });

  it("refuses to delete a capture that is not there", async () => {
    const service = new LocalDataService(makeStore());
    await expect(service.deleteEvidence("e-missing")).rejects.toThrow();
  });

  it("unlinks evidence from step-owned outcomes when deleting a job", async () => {
    const store = makeStore();
    const service = new LocalDataService(store);
    const job = await service.createJob({ name: "Job" });
    const step = await service.addStep({ job_id: job.id, name: "Step", order: 1 });
    const outcome = await service.addOutcome({
      job_id: job.id,
      step_id: step.id,
      statement: "Step-owned outcome",
      importance: 7,
      satisfaction: 3,
    });
    const evidence = await service.addEvidence({
      name: "Call notes",
      content: "quote",
      job_id: job.id,
      step_id: step.id,
      outcome_id: outcome.id,
    });

    await service.deleteJob(job.id);

    const saved = await store.getEvidence(evidence.id);
    expect(saved).toMatchObject({
      job_id: null,
      step_id: null,
      outcome_id: null,
    });
  });

  it("serializes concurrent step and outcome deletes so neither restores the other's cleared link", async () => {
    const store = makeStore();
    const service = new LocalDataService(store);
    const job = await service.createJob({ name: "Job" });
    const step = await service.addStep({ job_id: job.id, name: "Step", order: 1 });
    const outcome = await service.addOutcome({
      job_id: job.id,
      statement: "Job-level outcome",
      importance: 8,
      satisfaction: 4,
    });
    const evidence = await service.addEvidence({
      name: "Call notes",
      content: "quote",
      job_id: job.id,
      step_id: step.id,
      outcome_id: outcome.id,
    });

    await Promise.all([service.deleteStep(step.id!), service.deleteOutcome(outcome.id!)]);

    const saved = await store.getEvidence(evidence.id);
    expect(saved).toMatchObject({
      job_id: job.id,
      step_id: null,
      outcome_id: null,
    });
  });
});

describe("LocalDataService identity", () => {
  it("stamps every created record with its workspace and author", async () => {
    const store = makeStore();
    const service = new LocalDataService(store, fixedSession("alice"));

    const job = await service.createJob({ name: "Reduce onboarding time" });
    const step = await service.addStep({ job_id: job.id, name: "Sign up", order: 0 });
    const outcome = await service.addOutcome({
      job_id: job.id,
      statement: "I can invite a teammate",
      importance: 8,
      satisfaction: 3,
    });
    const evidence = await service.addEvidence({ name: "Call notes", content: "quote" });

    const records = [
      await store.getJob(job.id),
      await store.getStep(step.id!),
      await store.getOutcome(outcome.id!),
      await store.getEvidence(evidence.id),
    ];
    for (const record of records) {
      expect(record).toMatchObject({
        workspace_id: "ws-test",
        created_by: "alice",
        updated_by: "alice",
      });
    }
  });

  it("changes only updated_by on an edit, keeping the original author", async () => {
    const store = makeStore();
    const created = await new LocalDataService(store, fixedSession("alice")).createJob({
      name: "Reduce onboarding time",
    });

    const updated = await new LocalDataService(store, fixedSession("bob")).updateJob(
      created.id,
      { name: "Reduce time to first value" },
    );

    expect(updated.name).toBe("Reduce time to first value");
    expect(await store.getJob(created.id)).toMatchObject({
      workspace_id: "ws-test",
      created_by: "alice",
      updated_by: "bob",
    });
  });
});

describe("LocalDataService signal resilience and identity", () => {
  it("reports committed job, evidence, and score+snapshot writes even when signal recording fails", async () => {
    const store = makeStore();
    const service = new LocalDataService(store);
    const job = await service.createJob({ name: "Baseline job" });
    const outcome = await service.addOutcome({
      job_id: job.id,
      statement: "Reduce setup time",
      importance: 5,
      satisfaction: 5,
    });

    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const putSignal = vi.spyOn(store, "putSignal").mockRejectedValue(new StorageFullError());
    try {
      const createdJob = await service.createJob({ name: "Committed despite signal failure" });
      expect(await store.getJob(createdJob.id)).toBeDefined();

      const createdEvidence = await service.addEvidence({
        name: "Quote",
        content: "Took an hour",
        job_id: job.id,
      });
      expect(await store.getEvidence(createdEvidence.id)).toBeDefined();

      const updatedOutcome = await service.updateOutcome(outcome.id!, {
        importance: 9,
        satisfaction: 2,
        note: "wave 2",
      });
      expect(updatedOutcome.opportunity_score).toBe(16);
      const history = await service.listScoreHistory(outcome.id!);
      expect(history).toHaveLength(2);
      expect(history[1]).toMatchObject({
        importance: 9,
        satisfaction: 2,
        note: "wave 2",
      });
    } finally {
      putSignal.mockRestore();
      warn.mockRestore();
    }
  });

  it("produces fresh unread signals when an outcome returns to an earlier score", async () => {
    const store = makeStore();
    const data = new LocalDataService(store);
    const signals = new LocalSignalService(store);
    const job = await data.createJob({ name: "Job" });
    const outcome = await data.addOutcome({
      job_id: job.id,
      statement: "Ship faster",
      importance: 5,
      satisfaction: 5,
    });

    await data.updateOutcome(outcome.id!, { importance: 9, satisfaction: 2 });
    for (const item of await signals.list({ unreadOnly: true })) {
      await signals.markRead(item.id);
    }
    expect(await signals.unreadCount()).toBe(0);

    await data.updateOutcome(outcome.id!, { importance: 5, satisfaction: 5 });
    for (const item of await signals.list({ unreadOnly: true })) {
      await signals.markRead(item.id);
    }
    expect(await signals.unreadCount()).toBe(0);

    // Returning to 9/2 is a new change and must surface fresh unread notifications.
    await data.updateOutcome(outcome.id!, { importance: 9, satisfaction: 2 });
    const unread = await signals.list({ unreadOnly: true });
    expect(unread.map((item) => item.kind)).toEqual(["opportunity_crossed", "outcome_scored"]);
    expect(await signals.unreadCount()).toBe(2);

    // Retrying the same fact with the same sourceEventId still dedupes.
    const dup = await signals.record({
      kind: "outcome_scored",
      title: "duplicate",
      subjectKind: "outcome",
      subjectId: outcome.id!,
      discriminator: "importance=9,satisfaction=2",
      sourceEventId: "evt-fixed",
    });
    const dupRetry = await signals.record({
      kind: "outcome_scored",
      title: "duplicate",
      subjectKind: "outcome",
      subjectId: outcome.id!,
      discriminator: "importance=9,satisfaction=2",
      sourceEventId: "evt-fixed",
    });
    expect(dupRetry.id).toBe(dup.id);
  });
});
