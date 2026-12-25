/**
 * The local-primary path for segments and the strategy (#1291).
 *
 * Only the local store is used: a browser-only Studio must derive the same
 * segment and the same recommendation core does, without a sidecar.
 */
import { describe, expect, it } from "vitest";

import { MemoryLocalStore } from "../store/memoryStore";
import { LocalDataService } from "./localDataService";

async function serviceWithOutcomes() {
  const store = new MemoryLocalStore();
  const service = new LocalDataService(store);
  const job = await service.createJob({
    name: "Renewals are manual",
    description: "Renew contracts without manual rework",
  });
  const step = await service.addStep({
    job_id: job.id as string,
    name: "Complete the renewal",
    order: 1,
  });
  await service.addOutcome({
    job_id: job.id as string,
    step_id: step.id ?? null,
    statement: "Minimize the time to complete the renewal when the contract ends",
    importance: 9,
    satisfaction: 2,
  });
  await service.addOutcome({
    job_id: job.id as string,
    step_id: step.id ?? null,
    statement: "Minimize the time to complete the renewal while the team is remote",
    importance: 6,
    satisfaction: 5,
  });
  return { service, job };
}

describe("the local segmentation path", () => {
  it("forms the segment from the device's own outcomes", async () => {
    const { service, job } = await serviceWithOutcomes();

    const segments = await service.listSegments(job.id);

    expect(segments).toHaveLength(1);
    expect(segments[0].verdict).toBe("underserved");
    expect(segments[0].outcome_ids).toHaveLength(2);
    expect(segments[0].job_id).toBe(job.id);
  });

  it("honours the job scope", async () => {
    const { service } = await serviceWithOutcomes();
    const other = await service.createJob({ name: "Invoices are manual" });

    expect(await service.listSegments(other.id)).toEqual([]);
  });

  it("has no strategy before one is proposed", async () => {
    const { service, job } = await serviceWithOutcomes();

    expect(await service.getStrategy(job.id)).toBeNull();
  });

  it("proposes and remembers the differentiated path with its rejections", async () => {
    const { service, job } = await serviceWithOutcomes();
    const [segment] = await service.listSegments(job.id);

    const strategy = await service.proposeStrategy(job.id);

    expect(strategy.kind).toBe("differentiated");
    expect(strategy.segment_id).toBe(segment.id);
    expect(strategy.rejected.map((path) => path.kind).sort()).toEqual([
      "disruptive",
      "new_market",
    ]);
    expect(await service.getStrategy(job.id)).toEqual(strategy);
    // The canvas refresh asks without a job id; the latest pointer answers.
    expect(await service.getStrategy()).toEqual(strategy);
  });

  it("refuses to invent a strategy when the canvas has no evidence", async () => {
    const service = new LocalDataService(new MemoryLocalStore());
    const job = await service.createJob({ name: "Invoices are manual" });

    await expect(service.proposeStrategy(job.id)).rejects.toThrow(
      /No strategy is supported yet/,
    );
  });
});
