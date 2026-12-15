/**
 * The identity backfill (#1294) must finish after an open that died partway
 * through the stores, not only on the run that follows the schema upgrade.
 */
import "fake-indexeddb/auto";

import { openDB, type IDBPDatabase } from "idb";
import { afterEach, describe, expect, it } from "vitest";

import {
  BACKFILL_IDENTITY,
  DB_NAME,
  DB_VERSION,
  IDENTITY_BACKFILL_KEY,
  IDENTITY_STORES,
  migrationSteps,
  pendingIdentityStores,
  readIdentityBackfill,
  runIdentityBackfill,
  stampIdentity,
} from "./migrations";
import type { StudioDb } from "./migrations";
import { IndexedDbLocalStore } from "./indexedDbStore";

let counter = 0;

function databaseName(): string {
  counter += 1;
  return `identity-migration-${counter}`;
}

async function openAt(name: string, version: number): Promise<IDBPDatabase<StudioDb>> {
  return openDB<StudioDb>(name, version, {
    upgrade(database, oldVersion, newVersion) {
      for (const step of migrationSteps(oldVersion, newVersion ?? version)) {
        step(database);
      }
    },
  });
}

async function deleteDb(name: string): Promise<void> {
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(name);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

/** A record as a pre-seam build wrote it: no workspace and no author. */
function legacyJob(id: string) {
  return {
    id,
    name: "Legacy job",
    description: "",
    seq: 1,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

function legacyStep(id: string) {
  return {
    id,
    job_id: "job-1",
    name: "Legacy step",
    order: 0,
    seq: 2,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
}

describe("identity backfill", () => {
  afterEach(() => {
    counter += 1;
  });

  it("stampIdentity adds the owner without overwriting what a newer build wrote", () => {
    expect(stampIdentity({ id: "row" })).toEqual({
      ...BACKFILL_IDENTITY,
      id: "row",
    });
    expect(
      stampIdentity({
        id: "row",
        workspace_id: "ws-real",
        created_by: "alice",
        updated_by: "bob",
      }),
    ).toEqual({ id: "row", workspace_id: "ws-real", created_by: "alice", updated_by: "bob" });
  });

  it("backfills a v5 database to the current version with a workspace and author on every record", async () => {
    const name = databaseName();

    const legacy = await openAt(name, 5);
    await legacy.put("jobs", {
      id: "job-1",
      name: "Reduce onboarding time",
      description: "",
      seq: 1,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    } as never);
    await legacy.put("observations", {
      id: "obs-1",
      kind: "career",
      text: "I want to ship faster",
      data: {},
      status: "confirmed",
      confidence: 0.9,
      source_turn: null,
      created_at: "2026-01-01T00:00:00.000Z",
      updated_at: "2026-01-01T00:00:00.000Z",
    } as never);
    legacy.close();

    const upgraded = await openAt(name, DB_VERSION);
    await runIdentityBackfill(upgraded);
    expect(upgraded.version).toBe(DB_VERSION);
    expect(await upgraded.get("jobs", "job-1")).toMatchObject(BACKFILL_IDENTITY);
    expect(await upgraded.get("observations", "obs-1")).toMatchObject(BACKFILL_IDENTITY);
    upgraded.close();
  });

  it("treats a missing or stale marker as every store still pending", () => {
    expect(pendingIdentityStores(null)).toEqual([...IDENTITY_STORES]);
    // A marker from another schema speaks for rows that build read, not these.
    expect(
      pendingIdentityStores({ version: DB_VERSION - 1, stores: [...IDENTITY_STORES] }),
    ).toEqual([...IDENTITY_STORES]);
    expect(pendingIdentityStores({ version: DB_VERSION, stores: ["jobs"] })).toEqual(
      IDENTITY_STORES.filter((name) => name !== "jobs"),
    );
    expect(
      pendingIdentityStores({ version: DB_VERSION, stores: [...IDENTITY_STORES] }),
    ).toEqual([]);
  });

  it("finishes the stores a part-finished run left behind, then records them all", async () => {
    const name = databaseName();
    const db = await openAt(name, DB_VERSION);
    // The state an open leaves when `jobs` committed and the next store threw:
    // its row is stamped, the marker names it, and `steps` never ran.
    await db.put("jobs", { ...BACKFILL_IDENTITY, ...legacyJob("job-1") } as never);
    await db.put("steps", legacyStep("step-1") as never);
    await db.put("meta", {
      key: IDENTITY_BACKFILL_KEY,
      value: { version: DB_VERSION, stores: ["jobs"] },
    });

    await runIdentityBackfill(db);

    expect(await db.get("steps", "step-1")).toMatchObject(BACKFILL_IDENTITY);
    expect(await readIdentityBackfill(db)).toEqual({
      version: DB_VERSION,
      stores: [...IDENTITY_STORES],
    });
    db.close();
  });

  it("stamps rows left unstamped even though the schema is already current", async () => {
    // Exactly the state a backfill that died after migration 6 committed
    // leaves: the schema is current, so nothing upgrades, and the rows have no
    // owner. Opening the store must finish the job rather than skip it.
    const legacy = await openAt(DB_NAME, DB_VERSION);
    await legacy.put("jobs", legacyJob("job-1") as never);
    expect(await legacy.get("jobs", "job-1")).not.toHaveProperty("workspace_id");
    legacy.close();

    const store = await IndexedDbLocalStore.open();

    expect(await store.getJob("job-1")).toMatchObject(BACKFILL_IDENTITY);
    store.close();
    await deleteDb(DB_NAME);
  });

  it("keeps the owner a record already has and only fills what it lacks", async () => {
    const name = databaseName();
    const db = await openAt(name, DB_VERSION);
    const owned = { ...legacyJob("job-1"), workspace_id: "ws-real", created_by: "alice" };
    await db.put("jobs", owned as never);

    await runIdentityBackfill(db);

    expect(await db.get("jobs", "job-1")).toEqual({ ...BACKFILL_IDENTITY, ...owned });
    db.close();
  });
});
