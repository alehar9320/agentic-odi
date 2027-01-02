import { afterEach, describe, expect, it, vi } from "vitest";

import { setDataPort } from "../api/dataPort";
import { BffError } from "./errors";
import { StudioBff } from "./index";
import { MemoryLocalStore } from "./store/memoryStore";

afterEach(() => {
  vi.unstubAllGlobals();
  setDataPort("sidecar");
});

function makeBff() {
  const store = new MemoryLocalStore();
  return new StudioBff(store);
}

describe("StudioBff queued writes (#523)", () => {
  it("skips outbox rows when the local data port has no sync target", async () => {
    setDataPort("local");
    const bff = makeBff();

    const job = await bff.createJob({ name: "Local job" });
    const ev = await bff.addEvidence({
      name: "Local note",
      content: "Stays here",
      job_id: job.id,
    });
    await bff.promoteEvidence(ev.id, {
      target: "outcome",
      job_id: job.id,
      statement: "Local outcome",
      importance: 8,
      satisfaction: 3,
    });
    expect(await bff.listOutbox()).toHaveLength(0);

    setDataPort("sidecar");
    await bff.createJob({ name: "Synced job" });
    expect(await bff.listOutbox()).toHaveLength(1);
  });

  it("prunes retained outbox creates when deleting jobs, steps, outcomes, or evidence in local mode", async () => {
    const bff = makeBff();
    setDataPort("sidecar");
    const job = await bff.createJob({ name: "Earlier job" });
    const step = await bff.addStep({ job_id: job.id, name: "Earlier step", order: 1 });
    const outcome = await bff.addOutcome({
      job_id: job.id,
      step_id: step.id ?? null,
      statement: "Earlier outcome",
      importance: 8,
      satisfaction: 3,
    });
    const evidence = await bff.addEvidence({
      name: "Earlier evidence",
      content: "Quote",
      job_id: job.id,
    });
    expect(await bff.listOutbox()).toHaveLength(4);

    setDataPort("local");
    await bff.deleteEvidence(evidence.id!);
    expect((await bff.listOutbox()).map((r) => r.entity).sort()).toEqual(["job", "outcome", "step"]);

    await bff.deleteOutcome(outcome.id!);
    expect((await bff.listOutbox()).map((r) => r.entity).sort()).toEqual(["job", "step"]);

    await bff.deleteStep(step.id!);
    expect((await bff.listOutbox()).map((r) => r.entity)).toEqual(["job"]);

    await bff.deleteJob(job.id);
    expect(await bff.listOutbox()).toEqual([]);
  });

  it("applies a job, step, and outcome locally and enqueues one record each", async () => {
    const bff = makeBff();

    const job = await bff.createJob({ name: "Get a service to production" });
    const step = await bff.addStep({ job_id: job.id!, name: "Ship", order: 1 });
    const outcome = await bff.addOutcome({
      job_id: job.id!,
      statement: "Minimize the time from merge to production",
      importance: 9,
      satisfaction: 3,
    });

    // The records are the caller's to show now.
    expect(job.id).toBeTruthy();
    expect(step.id).toBeTruthy();
    expect(outcome.id).toBeTruthy();

    const records = await bff.listOutbox();
    expect(records).toHaveLength(3);
    // Three writes land in the same millisecond, so the store's tie-break is the
    // record id, not insertion order. Assert the set, not the order.
    expect(records.map((record) => [record.kind, record.entity]).sort()).toEqual([
      ["create", "job"],
      ["create", "outcome"],
      ["create", "step"],
    ]);
    expect(records.every((record) => record.state === "pending")).toBe(true);
    expect(records.map((record) => record.local_id).sort()).toEqual(
      [job.id, step.id, outcome.id].sort(),
    );
  });

  it("queues an update and a delete of an existing record", async () => {
    const bff = makeBff();
    const job = await bff.createJob({ name: "Job" });
    await bff.listOutbox();
    await bff.store.clearOutbox();

    await bff.updateJob(job.id, { name: "Renamed" });
    await bff.deleteJob(job.id);

    const records = await bff.listOutbox();
    expect(records.map((record) => record.kind).sort()).toEqual(["delete", "update"]);
    expect(records.every((record) => record.entity === "job")).toBe(true);
    expect(records.every((record) => record.local_id === job.id)).toBe(true);
  });

  it("queues a promoted job and a promoted outcome plus dependent evidence link", async () => {
    const bff = makeBff();
    const job = await bff.createJob({ name: "Deploy" });
    const ev1 = await bff.addEvidence({
      source_name: "Call",
      name: "Quote 1",
      content: "Rotating secrets takes forever.",
      job_id: job.id,
    });
    const ev2 = await bff.addEvidence({
      source_name: "Call",
      name: "Quote 2",
      content: "Deploy pipelines flake often.",
      job_id: job.id,
    });
    await bff.store.clearOutbox();

    const jobPromo = await bff.promoteEvidence(ev1.id, { target: "job", name: "Rotate secrets" });
    const outcomePromo = await bff.promoteEvidence(ev2.id, {
      target: "outcome",
      importance: 8,
      satisfaction: 3,
    });

    const records = await bff.listOutbox();
    const jobCreate = records.find((r) => r.entity === "job" && r.kind === "create");
    const outcomeCreate = records.find((r) => r.entity === "outcome" && r.kind === "create");
    const evidenceUpdate = records.find((r) => r.entity === "evidence" && r.kind === "update");

    expect(jobCreate?.local_id).toBe(jobPromo.result.id);
    expect(outcomeCreate?.local_id).toBe(outcomePromo.result.id);
    expect(evidenceUpdate?.local_id).toBe(ev2.id);
    expect(evidenceUpdate?.payload).toEqual({ outcome_id: outcomePromo.result.id });
    expect(evidenceUpdate?.depends_on).toEqual([outcomeCreate?.id]);

    // Repeating non-forced promotion on the already-linked quote creates no duplicate outbox entries.
    await bff.store.clearOutbox();
    const repeat = await bff.promoteEvidence(ev2.id, {
      target: "outcome",
      importance: 9,
      satisfaction: 2,
    });
    expect(repeat.result.id).toBe(outcomePromo.result.id);
    expect(await bff.listOutbox()).toEqual([]);
  });
});

describe("StudioBff workspace export/import", () => {
  it("exports an empty workspace as JSON with version 1", async () => {
    const bff = makeBff();
    const json = await bff.exportWorkspace();
    const snapshot = JSON.parse(json);
    expect(snapshot.version).toBe(1);
    expect(snapshot.exported_at).toBeDefined();
    expect(snapshot.jobs).toEqual([]);
    expect(snapshot.steps).toEqual([]);
    expect(snapshot.outcomes).toEqual([]);
    expect(snapshot.evidence).toEqual([]);
    expect(snapshot.observations).toEqual([]);
    expect(snapshot.conversations).toEqual([]);
    expect(snapshot.turns).toEqual([]);
    expect(snapshot.alternatives).toEqual([]);
    expect(snapshot.alternative_links).toEqual([]);
  });

  it("round-trips canvas data and alternatives through export and import", async () => {
    const bff = makeBff();
    const job = await bff.data.createJob({ name: "Job A" });
    await bff.data.createJob({ name: "Job B" });
    await bff.data.addStep({ job_id: job.id, name: "Step", order: 0 });
    const outcome = await bff.data.addOutcome({
      job_id: job.id,
      statement: "Minimize the time to rotate deployment secrets",
      importance: 8,
      satisfaction: 3,
    });
    const alternative = await bff.alternatives.add({
      job_id: job.id,
      name: "Renewal spreadsheet",
      kind: "manual",
      notes: "Rebuilt every week",
      source_kind: "customer",
    });
    await bff.alternatives.link(outcome.id!, {
      alternative_id: alternative.id!,
      adequacy: 3,
      usage_n: 5,
      note: "Painful but familiar",
    });

    const json = await bff.exportWorkspace();
    const snapshot = JSON.parse(json);
    expect(snapshot.jobs).toHaveLength(2);
    expect(snapshot.steps).toHaveLength(1);
    expect(snapshot.alternatives).toHaveLength(1);
    expect(snapshot.alternative_links).toHaveLength(1);

    const fresh = makeBff();
    await fresh.importWorkspace(json);
    const canvas = await fresh.data.fetchCanvas();
    expect(canvas.jobs.map((j) => j.name).sort()).toEqual(["Job A", "Job B"]);
    expect(canvas.steps).toHaveLength(1);
    expect(await fresh.alternatives.list(job.id)).toMatchObject([
      { name: "Renewal spreadsheet", kind: "manual", source_kind: "customer" },
    ]);
    expect(await fresh.alternatives.existingSolution(outcome.id!)).toBe("yes");
    expect(await fresh.alternatives.outcomeAlternatives(outcome.id!)).toMatchObject([
      {
        alternative: { name: "Renewal spreadsheet" },
        link: { adequacy: 3, usage_n: 5, note: "Painful but familiar" },
      },
    ]);
  });

  it("imports a legacy v1 snapshot that has no alternatives fields", async () => {
    const bff = makeBff();
    await bff.importWorkspace(
      JSON.stringify({
        version: 1,
        jobs: [],
        steps: [],
        outcomes: [],
        observations: [],
        conversations: [],
        turns: [],
      }),
    );
    expect(await bff.alternatives.list()).toEqual([]);
  });

  it("rejects invalid JSON on import", async () => {
    const bff = makeBff();
    await expect(bff.importWorkspace("not json")).rejects.toThrow();
  });

  it("rejects unsupported workspace version on import", async () => {
    const bff = makeBff();
    await expect(
      bff.importWorkspace(JSON.stringify({ version: 2 })),
    ).rejects.toThrow();
  });

  it("rejects a malformed snapshot without touching the workspace", async () => {
    const bff = makeBff();
    const job = await bff.data.createJob({ name: "Keep me" });

    let error: unknown;
    try {
      await bff.importWorkspace('{"version":1}');
    } catch (err) {
      error = err;
    }
    expect(error).toBeInstanceOf(BffError);
    expect((error as BffError).message).toBe(
      "The workspace file is not a valid version 1 workspace snapshot: jobs must be an array",
    );
    expect((error as BffError).studioError).toMatchObject({
      code: "validation",
      suggestion: "Export the workspace again and try importing the file unchanged.",
    });

    const canvas = await bff.data.fetchCanvas();
    expect(canvas.jobs.map((j) => j.id)).toEqual([job.id]);
  });

  it("rejects a snapshot whose record has no id, workspace untouched", async () => {
    const bff = makeBff();
    const job = await bff.data.createJob({ name: "Keep me" });
    const good = JSON.parse(await bff.exportWorkspace());
    delete good.jobs[0].id;

    await expect(bff.importWorkspace(JSON.stringify(good))).rejects.toThrow(/snapshot/i);

    const canvas = await bff.data.fetchCanvas();
    expect(canvas.jobs.map((j) => j.id)).toEqual([job.id]);
  });

  it("imports an older export without evidence, and rejects a non-array evidence field", async () => {
    const bff = makeBff();
    const job = await bff.data.createJob({ name: "Older export" });
    const older = JSON.parse(await bff.exportWorkspace());
    delete older.evidence;

    const fresh = makeBff();
    await fresh.importWorkspace(JSON.stringify(older));
    const canvas = await fresh.data.fetchCanvas();
    expect(canvas.jobs.map((j) => j.id)).toEqual([job.id]);

    older.evidence = { not: "an array" };
    await expect(fresh.importWorkspace(JSON.stringify(older))).rejects.toThrow(
      /evidence must be an array/i,
    );
    expect((await fresh.store.listJobs()).map((j) => j.id)).toEqual([job.id]);
  });

  it("rejects malformed alternatives or alternative_links without wiping the workspace", async () => {
    const bff = makeBff();
    const job = await bff.data.createJob({ name: "Keep me" });
    const outcome = await bff.data.addOutcome({
      job_id: job.id,
      statement: "Minimize errors",
      importance: 8,
      satisfaction: 3,
    });
    const alternative = await bff.alternatives.add({
      job_id: job.id,
      name: "Manual checklist",
      kind: "manual",
      source_kind: "customer",
    });
    await bff.alternatives.link(outcome.id!, {
      alternative_id: alternative.id!,
      adequacy: 3,
    });

    const base = JSON.parse(await bff.exportWorkspace());

    const nonArrayAlternatives = { ...base, alternatives: "bad" };
    await expect(bff.importWorkspace(JSON.stringify(nonArrayAlternatives))).rejects.toThrow(
      /alternatives must be an array/i,
    );

    const missingAltId = {
      ...base,
      alternatives: [{ ...base.alternatives[0], id: "" }],
    };
    await expect(bff.importWorkspace(JSON.stringify(missingAltId))).rejects.toThrow(
      /alternatives record must carry a string id/i,
    );

    const missingLinkKey = {
      ...base,
      alternative_links: [{ ...base.alternative_links[0], alternative_id: "" }],
    };
    await expect(bff.importWorkspace(JSON.stringify(missingLinkKey))).rejects.toThrow(
      /alternative_links record must carry string outcome_id and alternative_id/i,
    );

    const badLinkSeq = {
      ...base,
      alternative_links: [{ ...base.alternative_links[0], seq: "not-a-number" }],
    };
    await expect(bff.importWorkspace(JSON.stringify(badLinkSeq))).rejects.toThrow(
      /alternative_links record must carry a numeric seq/i,
    );

    expect((await bff.store.listJobs()).map((j) => j.id)).toEqual([job.id]);
    expect((await bff.alternatives.list(job.id)).map((a) => a.id)).toEqual([alternative.id]);
    expect(await bff.alternatives.outcomeAlternatives(outcome.id!)).toHaveLength(1);
  });

  it("importFromSidecar returns false when local already has data", async () => {
    const bff = makeBff();
    await bff.data.createJob({ name: "Existing" });
    const imported = await bff.importFromSidecar("http://mcp/mcp");
    expect(imported).toBe(false);
  });

  it("importFromSidecar imports canvas and memory when local is empty", async () => {
    const bff = makeBff();
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes("/api/canvas")) {
          return new Response(
            JSON.stringify({
              jobs: [{ id: "j-1", name: "Sidecar Job" }],
              steps: [
                { id: "s-1", job_id: "j-1", name: "Sidecar Step", order: 0 },
              ],
              outcomes: [
                {
                  id: "o-1",
                  job_id: "j-1",
                  statement: "Sidecar outcome",
                  importance: 8,
                  satisfaction: 3,
                },
              ],
              source: "mcp",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url.includes("/api/memory/observations")) {
          return new Response(
            JSON.stringify({
              observations: [
                {
                  id: "obs-1",
                  kind: "evidence",
                  text: "Sidecar observation",
                  data: {},
                  status: "confirmed",
                  confidence: 0.9,
                  source_turn: null,
                  created_at: "2026-01-01T00:00:00Z",
                  updated_at: "2026-01-01T00:00:00Z",
                },
              ],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return new Response(JSON.stringify({}), { status: 404 });
      }),
    );

    const imported = await bff.importFromSidecar("http://mcp/mcp");
    expect(imported).toBe(true);

    const canvas = await bff.data.fetchCanvas();
    expect(canvas.jobs.map((j) => j.name)).toEqual(["Sidecar Job"]);
    expect(canvas.steps.map((s) => s.name)).toEqual(["Sidecar Step"]);
    expect(canvas.outcomes.map((o) => o.statement)).toEqual([
      "Sidecar outcome",
    ]);
    expect(canvas.outcomes[0].opportunity_score).toBe(13);

    const memory = await bff.memory.listObservations();
    expect(memory).toHaveLength(1);
    expect(memory[0].text).toBe("Sidecar observation");

    vi.unstubAllGlobals();
  });
});

describe("StudioBff capture queue", () => {
  it("queues a capture and counts it until it syncs", async () => {
    const bff = makeBff();
    const job = await bff.data.createJob({ name: "Ship a service" });

    const queued = await bff.queueCapture({
      job_id: job.id!,
      statement: "Minimize the time it takes to ship",
      importance: 8,
      satisfaction: 3,
    });
    expect(queued.pending).toBe(true);
    expect(await bff.countQueuedCaptures()).toBe(1);
    expect((await bff.listQueuedCaptures()).map((o) => o.statement)).toEqual([
      "Minimize the time it takes to ship",
    ]);
  });

  it("replays each capture at most once across a losing second call", async () => {
    const bff = makeBff();
    const job = await bff.data.createJob({ name: "Ship a service" });
    await bff.queueCapture({
      job_id: job.id!,
      statement: "Minimize the time it takes to ship",
      importance: 8,
      satisfaction: 3,
    });

    const keys: string[] = [];
    const send = (record: { id: string }) => {
      keys.push(record.id);
    };
    await bff.replayCaptures(send);
    await bff.replayCaptures(send);

    expect(keys).toHaveLength(1);
    expect(await bff.countQueuedCaptures()).toBe(0);
  });

  it("keeps a refused capture and surfaces it instead of dropping it", async () => {
    const bff = makeBff();
    const job = await bff.data.createJob({ name: "Ship a service" });
    const queued = await bff.queueCapture({
      job_id: job.id!,
      statement: "Minimize the time it takes to ship",
      importance: 8,
      satisfaction: 3,
    });

    await bff.failQueuedCapture(queued.id!, "The sidecar refused this capture.");

    expect(await bff.countQueuedCaptures()).toBe(0);
    expect(await bff.listFailedCaptures()).toHaveLength(1);
    // The record is kept, not deleted: nothing is silently dropped.
    expect(await bff.store.getOutbox(queued.id!)).toMatchObject({
      state: "failed",
      last_error: "The sidecar refused this capture.",
    });
  });

  it("drops a queued capture the person no longer wants", async () => {
    const bff = makeBff();
    const job = await bff.data.createJob({ name: "Ship a service" });
    const queued = await bff.queueCapture({
      job_id: job.id!,
      statement: "Minimize the time it takes to ship",
      importance: 8,
      satisfaction: 3,
    });

    await bff.discardQueuedCapture(queued.id!);
    expect(await bff.countQueuedCaptures()).toBe(0);
    await expect(bff.discardQueuedCapture(queued.id!)).rejects.toThrow();
  });
});
