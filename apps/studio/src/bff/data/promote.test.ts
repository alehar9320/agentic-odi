/**
 * Replays the Python-generated promote fixture through the local service.
 *
 * The fixture is produced by `scripts/export_domain_fixtures.py promote` from
 * `ODIService.promote_evidence`, never typed by hand (#1087), and
 * `tests/scripts/test_export_domain_fixtures.py` fails when it drifts.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import type { Outcome } from "../../types";
import { BffError } from "../errors";
import { newId, nowIso } from "../id";
import { MemoryLocalStore } from "../store/memoryStore";
import type { StoredEvidence } from "../store/types";
import { LocalDataService } from "./localDataService";

interface EvidenceSpec {
  name?: string;
  content?: string;
  source_name?: string;
  source_kind?: string;
  confidence?: "verified" | "claimed";
}

interface FixtureCase {
  case: string;
  evidence: EvidenceSpec;
  payload: Record<string, unknown>;
  expected: Record<string, unknown>;
}

// Vitest runs with the studio package as its working directory.
const fixture: FixtureCase[] = JSON.parse(
  readFileSync(
    join(process.cwd(), "..", "..", "packages/core/tests/fixtures/promote-evidence.json"),
    "utf8",
  ),
);

const JOB_NAME = "Renewals are manual";

const ERROR_CODES: Record<string, string> = {
  ValidationError: "validation",
  EvidenceNotFoundError: "not_found",
};

async function seedEvidence(
  store: MemoryLocalStore,
  jobId: string | null,
  spec: EvidenceSpec,
): Promise<StoredEvidence> {
  const now = nowIso();
  const record: StoredEvidence = {
    id: newId(),
    workspace_id: "ws-test",
    created_by: "me",
    updated_by: "me",
    source_name: spec.source_name ?? "interview-1",
    source_kind: spec.source_kind ?? "interview",
    item_type: "manual",
    name: spec.name ?? "",
    content: spec.content ?? "",
    url: null,
    job_id: jobId,
    step_id: null,
    outcome_id: null,
    confidence: spec.confidence ?? "claimed",
    seq: await store.nextSeq(),
    created_at: now,
    updated_at: now,
  };
  await store.putEvidence(record);
  return record;
}

async function replay(entry: FixtureCase) {
  const store = new MemoryLocalStore();
  const service = new LocalDataService(store);
  const job = await service.createJob({ name: JOB_NAME });
  const evidence = await seedEvidence(
    store,
    entry.case === "outcome_missing_job" ? null : job.id,
    entry.evidence,
  );
  const promote = () =>
    service.promoteEvidence(evidence.id, entry.payload as never);
  return { service, job, evidence, promote };
}

describe("LocalDataService.promoteEvidence", () => {
  for (const entry of fixture) {
    it(`matches core: ${entry.case}`, async () => {
      const { service, job, promote } = await replay(entry);
      const expected = entry.expected;

      if (typeof expected.error === "string") {
        await expect(promote()).rejects.toMatchObject({
          studioError: {
            code: ERROR_CODES[expected.error],
            message: expected.message,
          },
        });
        return;
      }

      const first = await promote();
      expect(first.ok).toBe(true);

      if (expected.kind === "job") {
        const result = first.result as { name: string; description: string };
        expect(result.name).toBe(expected.label);
        // The browser trims a stored description; core keeps the raw text.
        expect(result.description.trim()).toBe(
          (expected.description as string).trim(),
        );
        return;
      }

      const outcome = first.result as Outcome;
      expect(outcome.statement).toBe(expected.statement);
      expect(outcome.importance).toBe(expected.importance);
      expect(outcome.satisfaction).toBe(expected.satisfaction);
      expect(outcome.opportunity_score).toBeCloseTo(
        expected.opportunity_score as number,
        9,
      );
      expect((outcome as { step_id?: string | null }).step_id ?? null).toBe(
        expected.step_id,
      );

      if (expected.same_outcome !== undefined) {
        const second = await promote();
        expect((second.result as Outcome).id === outcome.id).toBe(
          expected.same_outcome,
        );
        const canvas = await service.fetchCanvas();
        expect(canvas.outcomes.filter((item) => item.job_id === job.id)).toHaveLength(
          expected.outcome_count as number,
        );
      }
    });
  }

  it("links the evidence row to the outcome it promoted", async () => {
    const entry = fixture.find((item) => item.case === "outcome_verified_confidence");
    if (!entry) {
      throw new Error("fixture is missing outcome_verified_confidence");
    }
    const { service, evidence, promote } = await replay(entry);
    const promoted = await promote();
    const canvas = await service.fetchCanvas();
    const stored = (canvas.evidence ?? []).find((item) => item.id === evidence.id);
    expect(stored?.outcome_id).toBe((promoted.result as Outcome).id);
  });

  it("refuses an evidence id the store does not hold", async () => {
    const service = new LocalDataService(new MemoryLocalStore());
    await expect(
      service.promoteEvidence("missing", { target: "job" }),
    ).rejects.toBeInstanceOf(BffError);
  });
});
