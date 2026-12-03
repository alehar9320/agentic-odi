/** The browser's own secret store: ciphertext only, opt-in persistence, nothing left after a workspace clear. */
import "fake-indexeddb/auto";

import { deleteDB, openDB } from "idb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { IndexedDbLocalStore } from "../store/indexedDbStore";
import { DB_NAME, type StudioDb } from "../store/migrations";
import { BrowserSecretStore } from "./browserSecretStore";

describe("BrowserSecretStore", () => {
  beforeEach(async () => {
    await deleteDB(DB_NAME);
  });

  afterEach(async () => {
    await deleteDB(DB_NAME);
  });

  it("round-trips a remembered secret and stores only ciphertext", async () => {
    const store = await BrowserSecretStore.open();
    await store.set("model-key", "sk-test", { remember: true });

    expect(await store.get("model-key")).toBe("sk-test");

    const raw = await openDB<StudioDb>(DB_NAME);
    const record = await raw.get("secrets", "model-key");
    expect(JSON.stringify(record)).not.toContain("sk-test");
    raw.close();
    store.close();
  });

  it("reports status in the sidecar's shape", async () => {
    const store = await BrowserSecretStore.open();
    await store.set("model-key", "sk-test", { remember: true });

    const status = await store.status("model-key");
    expect(status.configured).toBe(true);
    expect(typeof status.set_at).toBe("string");
    store.close();
  });

  it("does not survive a reload when not remembered", async () => {
    const store = await BrowserSecretStore.open();
    await store.set("model-key", "sk-test", { remember: false });
    expect(await store.get("model-key")).toBe("sk-test");
    store.close();

    const reloaded = await BrowserSecretStore.open();
    expect(await reloaded.get("model-key")).toBeNull();
    reloaded.close();
  });

  it("drops a remembered secret when the workspace is cleared", async () => {
    const store = await BrowserSecretStore.open();
    await store.set("model-key", "sk-test", { remember: true });

    // Clearing the workspace deletes `meta`, which held the wrapping key, so a
    // record left behind would be unreadable ciphertext after a reload.
    const workspace = await IndexedDbLocalStore.open();
    await workspace.clearAll();
    workspace.close();

    expect(await store.status("model-key")).toEqual({ configured: false });
    expect(await store.get("model-key")).toBeNull();
    store.close();
  });

  it("clears a secret", async () => {
    const store = await BrowserSecretStore.open();
    await store.set("model-key", "sk-test", { remember: true });
    await store.clear("model-key");

    expect(await store.status("model-key")).toEqual({ configured: false });
    expect(await store.get("model-key")).toBeNull();
    store.close();
  });
});
