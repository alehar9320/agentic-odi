/// <reference types="node" />
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { MemoryLocalStore } from "../store/memoryStore";
import { LocalDataService } from "./localDataService";

/**
 * The local write path is a second production implementation, not a mock
 * (issue #1087). `apps/studio-api/tests/test_local_path_conformance.py`
 * replays `tests/fixtures/local-path.json` through `ODIService` and commits the
 * canvas each step produced to `local-path.expected.json`. This test replays
 * the same operations through `LocalDataService` and must land on the same
 * canvas. Ids are minted per side, so records are compared by name.
 */
const FIXTURE_DIR = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../tests/fixtures",
);

interface Operation {
  op: string;
  name?: string;
  description?: string;
  job?: string;
  step?: string;
  outcome?: string;
  statement?: string;
  importance?: number;
  satisfaction?: number;
  order?: number;
  content?: string;
}

interface Scenario {
  operations: Operation[];
}

interface Snapshot {
  jobs: Array<{ name: string; description: string }>;
  steps: Array<{ job: string | null; name: string; order: number }>;
  outcomes: Array<{
    job: string | null;
    statement: string;
    importance: number | null;
    satisfaction: number | null;
    opportunity_score: number | null;
  }>;
  evidence: Array<{
    name: string;
    content: string;
    job: string | null;
    outcome: string | null;
    step: string | null;
  }>;
}

function load<T>(file: string): T {
  return JSON.parse(readFileSync(resolve(FIXTURE_DIR, file), "utf8")) as T;
}

const byText = <T,>(key: (value: T) => string) => (a: T, b: T) =>
  key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0;

function resolveOptionalLink(
  mapping: ReadonlyMap<string | undefined, string | undefined>,
  id: string | null | undefined,
  label: string,
): string | null {
  if (id === null || id === undefined) {
    return null;
  }
  const name = mapping.get(id);
  if (name === undefined) {
    throw new Error(`Dangling ${label} link: ${id}`);
  }
  return name;
}

async function snapshot(service: LocalDataService): Promise<Snapshot> {
  const canvas = await service.fetchCanvas();
  const jobName = new Map(canvas.jobs.map((job) => [job.id, job.name]));
  const stepName = new Map(canvas.steps.map((step) => [step.id, step.name]));
  const outcomeStatement = new Map(canvas.outcomes.map((outcome) => [outcome.id, outcome.statement]));
  return {
    jobs: (canvas.jobs ?? [])
      .map((job) => ({ name: job.name ?? "", description: job.description ?? "" }))
      .sort(byText((job) => job.name)),
    steps: (canvas.steps ?? [])
      .map((step) => ({
        job: resolveOptionalLink(jobName, step.job_id, "step.job_id"),
        name: step.name ?? "",
        order: step.order ?? 0,
      }))
      .sort(byText((step) => `${step.job}\u0000${step.name}`)),
    outcomes: (canvas.outcomes ?? [])
      .map((outcome) => ({
        job: resolveOptionalLink(jobName, outcome.job_id, "outcome.job_id"),
        statement: outcome.statement ?? "",
        importance: outcome.importance ?? null,
        satisfaction: outcome.satisfaction ?? null,
        opportunity_score: outcome.opportunity_score ?? null,
      }))
      .sort(byText((outcome) => outcome.statement)),
    evidence: (canvas.evidence ?? [])
      .map((item) => ({
        name: item.name ?? "",
        content: item.content ?? "",
        job: resolveOptionalLink(jobName, item.job_id, "evidence.job_id"),
        outcome: resolveOptionalLink(outcomeStatement, item.outcome_id, "evidence.outcome_id"),
        step: resolveOptionalLink(stepName, item.step_id, "evidence.step_id"),
      }))
      .sort(byText((item) => item.name)),
  };
}

function required(map: Map<string, string>, key: string | undefined, label: string): string {
  const value = key === undefined ? undefined : map.get(key);
  if (value === undefined) {
    throw new Error(`${label} ${String(key)} was not created by an earlier operation`);
  }
  return value;
}

async function replay(scenario: Scenario): Promise<Snapshot[]> {
  const service = new LocalDataService(new MemoryLocalStore());
  const jobs = new Map<string, string>();
  const outcomes = new Map<string, string>();
  const steps = new Map<string, string>();
  const snapshots: Snapshot[] = [];
  for (const operation of scenario.operations) {
    switch (operation.op) {
      case "createJob": {
        const job = await service.createJob({
          name: operation.name ?? "",
          description: operation.description,
        });
        jobs.set(operation.name ?? "", job.id ?? "");
        break;
      }
      case "addOutcome": {
        const outcome = await service.addOutcome({
          job_id: required(jobs, operation.job, "job"),
          statement: operation.statement ?? "",
          importance: operation.importance ?? null,
          satisfaction: operation.satisfaction ?? null,
          ...(operation.step ? { step_id: required(steps, operation.step, "step") } : {}),
        });
        outcomes.set(operation.statement ?? "", outcome.id ?? "");
        break;
      }
      case "addStep": {
        const step = await service.addStep({
          job_id: required(jobs, operation.job, "job"),
          name: operation.name ?? "",
          order: operation.order ?? 1,
        });
        steps.set(operation.name ?? "", step.id ?? "");
        break;
      }
      case "addEvidence":
        await service.addEvidence({
          job_id: required(jobs, operation.job, "job"),
          name: operation.name ?? "",
          content: operation.content ?? "",
          ...(operation.outcome
            ? { outcome_id: required(outcomes, operation.outcome, "outcome") }
            : {}),
          ...(operation.step ? { step_id: required(steps, operation.step, "step") } : {}),
        });
        break;
      case "updateOutcome":
        await service.updateOutcome(required(outcomes, operation.outcome, "outcome"), {
          importance: operation.importance,
          satisfaction: operation.satisfaction,
        });
        break;
      case "deleteOutcome":
        await service.deleteOutcome(required(outcomes, operation.outcome, "outcome"));
        outcomes.delete(operation.outcome ?? "");
        break;
      case "deleteStep":
        await service.deleteStep(required(steps, operation.step, "step"));
        steps.delete(operation.step ?? "");
        break;
      case "deleteJob":
        await service.deleteJob(required(jobs, operation.job, "job"));
        jobs.delete(operation.job ?? "");
        break;
      default:
        throw new Error(`unknown operation ${operation.op}`);
    }
    snapshots.push(await snapshot(service));
  }
  return snapshots;
}

describe("the local write path", () => {
  it("produces the same canvas as ODIService for the shared scenario", async () => {
    const scenario = load<Scenario>("local-path.json");
    const expected = load<Snapshot[]>("local-path.expected.json");
    await expect(replay(scenario)).resolves.toEqual(expected);
  });

  it("rejects dangling foreign keys instead of normalizing them to null", async () => {
    const store = new MemoryLocalStore();
    const service = new LocalDataService(store);
    await store.putEvidence({
      id: "ev-dangling",
      name: "Orphan quote",
      content: "Missing outcome",
      job_id: null,
      step_id: null,
      outcome_id: "missing-outcome-id",
      seq: 1,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    });

    await expect(snapshot(service)).rejects.toThrow(/Dangling evidence\.outcome_id link/);
  });
});
