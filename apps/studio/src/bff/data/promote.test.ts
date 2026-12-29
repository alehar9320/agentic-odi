/**
 * Replays the Python-generated promote fixture through the local service.
 *
 * The fixture is produced by `scripts/export_domain_fixtures.py promote` from
 * `ODIService.promote_evidence`, never typed by hand (#1087), and
 * `tests/scripts/test_export_domain_fixtures.py` fails when it drifts.
 */
import "fake-indexeddb/auto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import type { Outcome } from "../../types";
import { BffError } from "../errors";
import { newId, nowIso } from "../id";
import { DB_NAME, IndexedDbLocalStore } from "../store/indexedDbStore";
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

  it("splits fallback labels on CR, VT, FF, NEL, U+2028, and U+2029 like Python splitlines", async () => {
    for (const sep of ["\r", "\v", "\f", "\u0085", "\u2028", "\u2029"]) {
      const store = new MemoryLocalStore();
      const service = new LocalDataService(store);
      const job = await service.createJob({ name: JOB_NAME });
      const ev = await seedEvidence(store, job.id, {
        name: "",
        content: `Renewals${sep}Our rep rebuilds the sheet`,
      });
      const promoted = await service.promoteEvidence(ev.id, {
        target: "outcome",
        importance: 8,
        satisfaction: 3,
      });
      expect((promoted.result as Outcome).statement).toBe("Renewals");
      const asJob = await service.promoteEvidence(ev.id, { target: "job" });
      expect((asJob.result as { name: string }).name).toBe("Renewals");
    }
  });

  it("deduplicates cross-row quotes using Unicode case folding (Straße vs STRASSE vs STRAẞE)", async () => {
    const store = new MemoryLocalStore();
    const service = new LocalDataService(store);
    const job = await service.createJob({ name: JOB_NAME });
    const first = await seedEvidence(store, job.id, {
      source_kind: "interview",
      source_name: "crm-1",
      content: "Straße",
      confidence: "verified",
    });
    const second = await seedEvidence(store, job.id, {
      source_kind: "interview",
      source_name: "crm-1",
      content: "STRASSE",
      confidence: "verified",
    });
    const third = await seedEvidence(store, job.id, {
      source_kind: "interview",
      source_name: "crm-1",
      content: "STRAẞE",
      confidence: "verified",
    });
    const otherSource = await seedEvidence(store, job.id, {
      source_kind: "interview",
      source_name: "crm-2",
      content: "STRASSE",
      confidence: "verified",
    });

    const p1 = await service.promoteEvidence(first.id, {
      target: "outcome",
      importance: 8,
      satisfaction: 3,
    });
    const p2 = await service.promoteEvidence(second.id, {
      target: "outcome",
      importance: 8,
      satisfaction: 3,
    });
    const p3 = await service.promoteEvidence(third.id, {
      target: "outcome",
      importance: 8,
      satisfaction: 3,
    });
    expect((p2.result as Outcome).id).toBe((p1.result as Outcome).id);
    expect((p3.result as Outcome).id).toBe((p1.result as Outcome).id);
    expect(await service.listOutcomeEvidence((p1.result as Outcome).id!)).toHaveLength(3);

    const pOther = await service.promoteEvidence(otherSource.id, {
      target: "outcome",
      importance: 8,
      satisfaction: 3,
    });
    expect((pOther.result as Outcome).id).not.toBe((p1.result as Outcome).id);
  });

  it("serializes concurrent promotions of the same quote so only one outcome is created", async () => {
    const store = new MemoryLocalStore();
    const service = new LocalDataService(store);
    const job = await service.createJob({ name: JOB_NAME });
    const ev = await seedEvidence(store, job.id, {
      content: "Deploy takes all day.",
      confidence: "verified",
    });

    const [first, second] = await Promise.all([
      service.promoteEvidence(ev.id, { target: "outcome", importance: 8, satisfaction: 3 }),
      service.promoteEvidence(ev.id, { target: "outcome", importance: 9, satisfaction: 2 }),
    ]);

    expect((second.result as Outcome).id).toBe((first.result as Outcome).id);
    const canvas = await service.fetchCanvas();
    expect(canvas.outcomes).toHaveLength(1);

    const forced = await service.promoteEvidence(ev.id, {
      target: "outcome",
      statement: "Second outcome",
      importance: 7,
      satisfaction: 4,
      force: true,
    });
    expect((forced.result as Outcome).id).not.toBe((first.result as Outcome).id);
    expect((await service.fetchCanvas()).outcomes).toHaveLength(2);
  });

  it("rolls back outcome and score history when linking evidence fails", async () => {
    const store = new MemoryLocalStore();
    const service = new LocalDataService(store);
    const job = await service.createJob({ name: JOB_NAME });
    const ev = await seedEvidence(store, job.id, {
      content: "Atomic failure test quote",
      confidence: "verified",
    });
    vi.spyOn(store, "putEvidence").mockRejectedValueOnce(new Error("storage write failed"));

    await expect(
      service.promoteEvidence(ev.id, { target: "outcome", importance: 8, satisfaction: 3 }),
    ).rejects.toThrow("storage write failed");

    const canvas = await service.fetchCanvas();
    expect(canvas.outcomes).toHaveLength(0);
    expect(await store.listScoreSnapshots()).toHaveLength(0);
    expect((await store.getEvidence(ev.id))?.outcome_id).toBeNull();
  });

  describe("IndexedDbLocalStore atomic promotion", () => {
    afterEach(async () => {
      await indexedDB.deleteDatabase(DB_NAME);
    });

    it("rolls back outcome, snapshot, and evidence in IndexedDB on failure and serializes concurrent calls", async () => {
      const store = await IndexedDbLocalStore.open();
      try {
        const service = new LocalDataService(store);
        const job = await service.createJob({ name: JOB_NAME });
        const now = nowIso();
        await store.putEvidence({
          id: "ev-idb",
          workspace_id: "local",
          created_by: "local",
          updated_by: "local",
          source_name: "interview",
          source_kind: "interview",
          item_type: "manual",
          name: "Quote",
          content: "IndexedDB atomic test",
          url: null,
          job_id: job.id,
          step_id: null,
          outcome_id: null,
          confidence: "verified",
          seq: await store.nextSeq(),
          created_at: now,
          updated_at: now,
        });

        await expect(
          store.writeTransaction(async (tx) => {
            await tx.putOutcome({
              id: "o-rollback",
              workspace_id: "local",
              created_by: "local",
              updated_by: "local",
              job_id: job.id,
              step_id: null,
              statement: "Should roll back",
              importance: 8,
              satisfaction: 3,
              opportunity_score: 13,
              seq: await tx.nextSeq(),
              created_at: now,
              updated_at: now,
            });
            await tx.putScoreSnapshot({
              id: "s-rollback",
              outcome_id: "o-rollback",
              at: now,
              importance: 8,
              satisfaction: 3,
              opportunity_score: 13,
              importance_n: null,
              satisfaction_n: null,
              score_method: "estimate",
              note: null,
            });
            throw new Error("abort inside transaction");
          }),
        ).rejects.toThrow("abort inside transaction");

        expect(await store.listOutcomes()).toHaveLength(0);
        expect(await store.listScoreSnapshots()).toHaveLength(0);

        const [a, b] = await Promise.all([
          service.promoteEvidence("ev-idb", { target: "outcome", importance: 8, satisfaction: 3 }),
          service.promoteEvidence("ev-idb", { target: "outcome", importance: 9, satisfaction: 2 }),
        ]);
        expect((b.result as Outcome).id).toBe((a.result as Outcome).id);
        expect(await store.listOutcomes()).toHaveLength(1);
        expect(await store.listScoreSnapshots()).toHaveLength(1);
        expect(await service.listOutcomeEvidence((a.result as Outcome).id!)).toHaveLength(1);
      } finally {
        store.close();
      }
    });
  });
});
