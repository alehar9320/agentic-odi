/** The browser's own secret store: ciphertext only, opt-in persistence, nothing left after a workspace clear. */
import "fake-indexeddb/auto";

import { deleteDB, openDB } from "idb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { getStudioBff, resetStudioBffForTests } from "../index";
import { IndexedDbLocalStore } from "../store/indexedDbStore";
import { DB_NAME, DB_VERSION, type StudioDb } from "../store/migrations";
import {
  BrowserSecretStore,
  modelKeyFor,
  openBrowserSecretStore,
  resetBrowserSecretStoreForTests,
} from "./index";

function readAllLocalStorageValues(): string {
  const keys = Array.from(
    { length: localStorage.length },
    (_, index) => localStorage.key(index) ?? "",
  );
  return keys.map((key) => localStorage.getItem(key) ?? "").join("\n");
}

describe("BrowserSecretStore", () => {
  beforeEach(async () => {
    await resetBrowserSecretStoreForTests();
    await deleteDB(DB_NAME);
  });

  afterEach(async () => {
    await resetBrowserSecretStoreForTests();
    await deleteDB(DB_NAME);
  });

  it("round-trips a remembered secret and stores only ciphertext", async () => {
    const store = await BrowserSecretStore.open();
    await store.set("model-key", "sk-test", { remember: true });

    expect(await store.get("model-key")).toBe("sk-test");
    expect(await store.isRemembered("model-key")).toBe(true);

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
    expect(await store.isRemembered("model-key")).toBe(false);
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

  it("generates a new wrapping key after clearAll so a new save on the same instance survives reload", async () => {
    const store = await BrowserSecretStore.open();
    await store.set("model-key", "sk-before-clear", { remember: true });

    const workspace = await IndexedDbLocalStore.open();
    await workspace.clearAll();
    workspace.close();

    // Saving again on the already-open store must not encrypt with the old
    // cached wrapping key that `clearAll` deleted from `meta`.
    await store.set("model-key", "sk-after-clear", { remember: true });
    store.close();

    const reopened = await BrowserSecretStore.open();
    expect(await reopened.get("model-key")).toBe("sk-after-clear");
    reopened.close();
  });

  it("shares one wrapping key across concurrent first-time remembered saves", async () => {
    const first = await BrowserSecretStore.open();
    const second = await BrowserSecretStore.open();

    await Promise.all([
      first.set("model-key", "sk-first", { remember: true }),
      second.set("other-key", "sk-second", { remember: true }),
    ]);
    first.close();
    second.close();

    const reopened = await BrowserSecretStore.open();
    expect(await reopened.get("model-key")).toBe("sk-first");
    expect(await reopened.get("other-key")).toBe("sk-second");
    reopened.close();
  });

  it("serializes overlapping writes so an earlier save cannot overwrite a later one", async () => {
    const store = await BrowserSecretStore.open();
    await Promise.all([
      store.set("model-key", "sk-k1", { remember: true }),
      store.set("model-key", "sk-k2", { remember: true }),
    ]);
    store.close();

    const reopened = await BrowserSecretStore.open();
    expect(await reopened.get("model-key")).toBe("sk-k2");
    reopened.close();
  });

  it("closes the cached store on versionchange so upgrades do not block and future opens recover", async () => {
    const cached = await openBrowserSecretStore();
    await cached.set("model-key", "sk-before-upgrade", { remember: true });

    // Without a versionchange listener, opening DB_VERSION + 1 stalls on `blocked`.
    const upgraded = await openDB(DB_NAME, DB_VERSION + 1);
    expect(upgraded.version).toBe(DB_VERSION + 1);
    upgraded.close();

    // Reopening at the current schema after deleting the higher-version DB must
    // not hand back the closed instance.
    await deleteDB(DB_NAME);
    const fresh = await openBrowserSecretStore();
    expect(fresh).not.toBe(cached);
    await fresh.set("model-key", "sk-fresh", { remember: true });
    expect(await fresh.get("model-key")).toBe("sk-fresh");
  });

  it("keeps the plaintext out of the workspace export, storage facts and localStorage", async () => {
    const store = await BrowserSecretStore.open();
    await store.set("model-key", "sk-leak-guard", { remember: true });

    // The copy beside the field promises the key never reaches an export or a
    // diagnostic. Read the two paths a person can hand to someone else.
    const bff = await getStudioBff();
    expect(await bff.exportWorkspace()).not.toContain("sk-leak-guard");
    expect(JSON.stringify(await bff.storageFacts())).not.toContain("sk-leak-guard");

    // Positive control: prove our localStorage scanner actually reads entries
    // from setup.ts's MemoryStorage (Object.keys(localStorage) does not).
    localStorage.setItem("test.leak-canary", "sk-canary-visible");
    expect(readAllLocalStorageValues()).toContain("sk-canary-visible");
    localStorage.removeItem("test.leak-canary");

    expect(readAllLocalStorageValues()).not.toContain("sk-leak-guard");

    await resetStudioBffForTests();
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

describe("modelKeyFor transport guard", () => {
  beforeEach(async () => {
    await resetBrowserSecretStoreForTests();
    await deleteDB(DB_NAME);
    const store = await openBrowserSecretStore();
    await store.set("model-key", "sk-browser", { remember: true });
  });

  afterEach(async () => {
    await resetBrowserSecretStoreForTests();
    await deleteDB(DB_NAME);
  });

  it("fills the stored key for https and loopback http endpoints", async () => {
    expect(
      await modelKeyFor({
        base_url: "https://api.example.com/v1",
        api_key: "",
        model: "gpt",
      }),
    ).toBe("sk-browser");

    expect(
      await modelKeyFor({
        base_url: "http://127.0.0.1:11434/v1",
        api_key: "",
        model: "qwen3",
      }),
    ).toBe("sk-browser");
  });

  it("never returns the browser-held key for cleartext non-loopback http endpoints", async () => {
    expect(
      await modelKeyFor({
        base_url: "http://api.example.com/v1",
        api_key: "",
        model: "gpt",
      }),
    ).toBe("");

    expect(
      await modelKeyFor({
        base_url: "http://192.168.1.40:11434/v1",
        api_key: "",
        model: "qwen3",
      }),
    ).toBe("");
  });
});
