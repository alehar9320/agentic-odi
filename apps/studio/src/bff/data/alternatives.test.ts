/**
 * Replays the Python-generated alternatives fixture through the local service.
 *
 * The fixture is produced by `scripts/export_domain_fixtures.py alternatives`
 * from `ODIService`, never typed by hand (#1289), and
 * `tests/scripts/test_export_domain_fixtures.py` fails when it drifts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { MemoryLocalStore } from "../store/memoryStore";
import { LocalDataService } from "./localDataService";
import { LocalAlternativesService } from "./localAlternativesService";

interface Step {
  case: string;
  action: Record<string, unknown>;
  expected: {
    alternatives: Array<{
      name: string;
      kind: string;
      notes: string | null;
      source_kind: string;
    }>;
    links: Array<{
      alternative: string;
      adequacy: number;
      usage_n: number | null;
      note: string | null;
    }>;
    existing_solution: string;
  };
}

interface Fixture {
  job: string;
  outcome: string;
  steps: Step[];
}

const fixture: Fixture = JSON.parse(
  readFileSync(
    join(process.cwd(), "..", "..", "packages/core/tests/fixtures/alternatives.json"),
    "utf8",
  ),
);

async function state(
  service: LocalAlternativesService,
  jobId: string,
  outcomeId: string,
) {
  const alternatives = await service.list(jobId);
  const links = await service.outcomeAlternatives(outcomeId);
  return {
    alternatives: alternatives.map((alternative) => ({
      name: alternative.name,
      kind: alternative.kind,
      notes: alternative.notes ?? null,
      source_kind: alternative.source_kind,
    })),
    links: links.map((pair) => ({
      alternative: pair.alternative.name,
      adequacy: pair.link.adequacy,
      usage_n: pair.link.usage_n ?? null,
      note: pair.link.note ?? null,
    })),
    existing_solution: await service.existingSolution(outcomeId),
  };
}

describe("LocalAlternativesService", () => {
  it("replays the core fixture step by step", async () => {
    const store = new MemoryLocalStore();
    const data = new LocalDataService(store);
    const service = new LocalAlternativesService(store);
    const job = await data.createJob({ name: fixture.job });
    const outcome = await data.addOutcome({
      job_id: job.id!,
      statement: fixture.outcome,
      importance: 8,
      satisfaction: 3,
    });
    const ids = new Map<string, string>();

    for (const step of fixture.steps) {
      const action = step.action;
      if (action.type === "add") {
        const added = await service.add({
          job_id: job.id!,
          name: String(action.name),
          kind: String(action.kind),
          notes: action.notes as string | undefined,
          source_kind: action.source_kind as string | undefined,
        });
        ids.set(added.name ?? "", added.id ?? "");
      } else if (action.type === "link") {
        await service.link(outcome.id!, {
          alternative_id: ids.get(String(action.alternative)) ?? "",
          adequacy: Number(action.adequacy),
          usage_n: action.usage_n as number | undefined,
          note: action.note as string | undefined,
        });
      } else if (action.type === "unlink") {
        await service.unlink(outcome.id!, ids.get(String(action.alternative)) ?? "");
      } else if (action.type === "delete") {
        await service.remove(ids.get(String(action.alternative)) ?? "");
      }
      expect(await state(service, job.id!, outcome.id!), step.case).toEqual(step.expected);
    }
  });

  it("refuses a link across jobs", async () => {
    const store = new MemoryLocalStore();
    const data = new LocalDataService(store);
    const service = new LocalAlternativesService(store);
    const first = await data.createJob({ name: "First job" });
    const second = await data.createJob({ name: "Second job" });
    const outcome = await data.addOutcome({
      job_id: first.id,
      statement: "Minimize the time to complete a renewal when the contract ends",
      importance: 8,
      satisfaction: 3,
    });
    const alternative = await service.add({
      job_id: second.id,
      name: "Other job tool",
      kind: "product",
    });

    await expect(
      service.link(outcome.id!, { alternative_id: alternative.id! ?? "", adequacy: 5 }),
    ).rejects.toMatchObject({ studioError: { code: "validation" } });
  });

  it("cascades links when an outcome is deleted and the inventory when a job is", async () => {
    const store = new MemoryLocalStore();
    const data = new LocalDataService(store);
    const service = new LocalAlternativesService(store);
    const job = await data.createJob({ name: fixture.job });
    const outcome = await data.addOutcome({
      job_id: job.id!,
      statement: fixture.outcome,
      importance: 8,
      satisfaction: 3,
    });
    const alternative = await service.add({
      job_id: job.id!,
      name: "Renewal spreadsheet",
      kind: "manual",
    });
    await service.link(outcome.id!, { alternative_id: alternative.id! ?? "", adequacy: 3 });

    await data.deleteOutcome(outcome.id!);
    expect(await store.listAlternativeLinks()).toEqual([]);
    expect(await service.list(job.id!)).toHaveLength(1);

    await data.deleteJob(job.id!);
    expect(await service.list(job.id!)).toEqual([]);
  });
});
