import "fake-indexeddb/auto";

import { openDB, type IDBPDatabase } from "idb";
import { afterEach, describe, expect, it } from "vitest";

import {
  BACKFILL_IDENTITY,
  DB_VERSION,
  migrationSteps,
  runIdentityBackfill,
  stampIdentity,
} from "./migrations";
import type { StudioDb } from "./migrations";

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

  it("backfills a v5 database to v6 with a workspace and author on every record", async () => {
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
    expect(upgraded.version).toBe(6);
    expect(await upgraded.get("jobs", "job-1")).toMatchObject(BACKFILL_IDENTITY);
    expect(await upgraded.get("observations", "obs-1")).toMatchObject(BACKFILL_IDENTITY);
    upgraded.close();
  });
});
