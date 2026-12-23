/**
 * The browser path for segments and the strategy they imply (#1291).
 *
 * The rules themselves are pinned to Python by `src/domain/*.test.ts`; this
 * test covers the local service that feeds them the canvas and records the
 * proposal, so the wiring cannot drift from the store.
 */
import { describe, expect, it } from "vitest";

import { MemoryLocalStore } from "../store/memoryStore";
import { LocalDataService } from "./localDataService";

async function withScoredCanvas() {
  const service = new LocalDataService(new MemoryLocalStore());
  const job = await service.createJob({ name: "Renewals are manual" });
  await service.addOutcome({
    job_id: job.id,
    statement: "Minimize the time to complete a renewal when the contract ends",
    importance: 9,
    satisfaction: 3,
  });
  await service.addOutcome({
    job_id: job.id,
    statement: "Minimize the number of errors when the contract renews",
    importance: 6,
    satisfaction: 6,
  });
  return { service, job };
}

describe("local segments service", () => {
  it("computes one segment for the job's scored outcomes", async () => {
    const { service, job } = await withScoredCanvas();

    const segments = await service.listSegments(job.id);

    expect(segments).toHaveLength(1);
    expect(segments[0].verdict).toBe("underserved");
    expect(segments[0].outcome_ids).toHaveLength(2);
    expect(segments[0].basis).toBe("job_step_inference");
  });

  it("records the proposed strategy so a later read returns the same bet", async () => {
    const { service, job } = await withScoredCanvas();
    expect(await service.getStrategy(job.id)).toBeNull();

    const proposed = await service.proposeStrategy(job.id);
    const recorded = await service.getStrategy(job.id);

    expect(proposed.kind).toBe("differentiated");
    expect(recorded?.id).toBe(proposed.id);
    expect(recorded?.rejected.map((path) => path.kind)).toEqual(["disruptive", "new_market"]);
  });

  it("refuses to invent a bet when nothing is scored", async () => {
    const service = new LocalDataService(new MemoryLocalStore());
    const job = await service.createJob({ name: "Renewals are manual" });

    await expect(service.proposeStrategy(job.id)).rejects.toThrow(/No path is supported yet/);
    expect(await service.getStrategy(job.id)).toBeNull();
  });

  it("refuses a job the store does not hold", async () => {
    const service = new LocalDataService(new MemoryLocalStore());

    await expect(service.listSegments("missing")).rejects.toThrow(/was not found/);
    await expect(service.proposeStrategy("missing")).rejects.toThrow(/was not found/);
  });
});
