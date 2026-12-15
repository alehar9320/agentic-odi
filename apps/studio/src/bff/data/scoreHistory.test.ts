import { describe, expect, it } from "vitest";

import { opportunityScore } from "../../lib/odi";
import { MemoryLocalStore } from "../store/memoryStore";
import { LocalDataService } from "./localDataService";

function makeService() {
  const store = new MemoryLocalStore();
  return new LocalDataService(store);
}

async function seedOutcome(service: LocalDataService) {
  const job = await service.createJob({ name: "Job" });
  const outcome = await service.addOutcome({
    job_id: job.id,
    statement: "Customers need a faster way to reconcile invoices",
    importance: 8,
    satisfaction: 3,
  });
  return { job, id: outcome.id as string };
}

describe("LocalDataService score history", () => {
  it("addOutcome writes one snapshot", async () => {
    const service = makeService();
    const { id } = await seedOutcome(service);

    const history = await service.listScoreHistory(id);

    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      outcome_id: id,
      importance: 8,
      satisfaction: 3,
      opportunity_score: opportunityScore(8, 3),
    });
  });

  it("updateOutcome that changes importance or satisfaction writes one more, carrying the note", async () => {
    const service = makeService();
    const { id } = await seedOutcome(service);

    await service.updateOutcome(id, {
      importance: 2,
      satisfaction: 9,
      note: "re-scored after the second study wave",
    });

    const history = await service.listScoreHistory(id);
    expect(history).toHaveLength(2);
    expect(history[1]).toMatchObject({
      importance: 2,
      satisfaction: 9,
      opportunity_score: opportunityScore(2, 9),
      note: "re-scored after the second study wave",
    });
  });

  it("updateOutcome that changes only the statement writes none", async () => {
    const service = makeService();
    const { id } = await seedOutcome(service);

    await service.updateOutcome(id, { statement: "A reworded statement" });

    const history = await service.listScoreHistory(id);
    expect(history).toHaveLength(1);
  });

  it("listScoreHistory returns oldest-first in the ScoreSnapshot shape", async () => {
    const service = makeService();
    const { id } = await seedOutcome(service);
    await service.updateOutcome(id, { importance: 6, satisfaction: 4 });

    const history = await service.listScoreHistory(id);

    expect(history.map((snapshot) => snapshot.importance)).toEqual([8, 6]);
    for (const snapshot of history) {
      expect(typeof snapshot.id).toBe("string");
      expect(typeof snapshot.at).toBe("string");
      expect(snapshot.outcome_id).toBe(id);
    }
  });

  it("deleteOutcome deletes its snapshots, matching the cascade", async () => {
    const service = makeService();
    const { id } = await seedOutcome(service);
    await service.updateOutcome(id, { importance: 6, satisfaction: 4 });

    await service.deleteOutcome(id);

    expect(await service.listScoreHistory(id)).toEqual([]);
  });
});