import { describe, expect, it, vi, beforeEach } from "vitest";

import {
  readPaletteRecents,
  writePaletteRecents,
  addPaletteRecent,
  clearPaletteRecents,
  MAX_RECENTS,
  PALETTE_RECENTS_KEY,
} from "./paletteRecents";

function createMemoryStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  };
}

describe("paletteRecents storage", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("reads empty array when no storage", () => {
    expect(readPaletteRecents(null)).toEqual([]);
    expect(readPaletteRecents(createMemoryStorage())).toEqual([]);
  });

  it("reads empty array for malformed JSON", () => {
    const storage = createMemoryStorage({ [PALETTE_RECENTS_KEY]: "{not json" });
    expect(readPaletteRecents(storage)).toEqual([]);
  });

  it("reads empty array for non-array JSON", () => {
    const storage = createMemoryStorage({ [PALETTE_RECENTS_KEY]: '"string"' });
    expect(readPaletteRecents(storage)).toEqual([]);
  });

  it("reads valid recents and filters invalid ids", () => {
    const storage = createMemoryStorage({
      [PALETTE_RECENTS_KEY]: JSON.stringify(["landscape", "invalid", "records", "jobs"]),
    });
    expect(readPaletteRecents(storage)).toEqual(["landscape", "records"]);
  });

  it("deduplicates keeping first occurrence", () => {
    const storage = createMemoryStorage({
      [PALETTE_RECENTS_KEY]: JSON.stringify(["landscape", "records", "landscape", "settings"]),
    });
    expect(readPaletteRecents(storage)).toEqual(["landscape", "records", "settings"]);
  });

  it("caps at MAX_RECENTS", () => {
    const validPanels = ["landscape", "records", "brief", "jobmap", "segments", "evidence", "capture", "memory", "catchup", "schedule", "dashboard", "settings"];
    const many = Array.from({ length: 15 }, (_, i) => validPanels[i % validPanels.length]);
    const storage = createMemoryStorage({
      [PALETTE_RECENTS_KEY]: JSON.stringify(many),
    });
    expect(readPaletteRecents(storage).length).toBe(MAX_RECENTS);
  });

  it("writes recents to storage", () => {
    const storage = createMemoryStorage();
    writePaletteRecents(["landscape", "records"], storage);
    expect(JSON.parse(storage.getItem(PALETTE_RECENTS_KEY)!)).toEqual(["landscape", "records"]);
  });

  it("write does not throw when storage fails", () => {
    const failingStorage = {
      getItem: () => null,
      setItem: () => { throw new Error("quota exceeded"); },
      removeItem: () => {},
    };
    expect(() => writePaletteRecents(["landscape"], failingStorage)).not.toThrow();
  });

  it("addPaletteRecent prepends and deduplicates", () => {
    const storage = createMemoryStorage({
      [PALETTE_RECENTS_KEY]: JSON.stringify(["records", "settings"]),
    });
    addPaletteRecent("landscape", storage);
    expect(readPaletteRecents(storage)).toEqual(["landscape", "records", "settings"]);
  });

  it("addPaletteRecent moves existing to front", () => {
    const storage = createMemoryStorage({
      [PALETTE_RECENTS_KEY]: JSON.stringify(["landscape", "records", "settings"]),
    });
    addPaletteRecent("records", storage);
    expect(readPaletteRecents(storage)).toEqual(["records", "landscape", "settings"]);
  });

  it("addPaletteRecent caps at MAX_RECENTS", () => {
    const validPanels = ["landscape", "records", "brief", "jobmap", "segments", "evidence", "capture", "memory", "catchup", "schedule", "dashboard", "settings"];
    const storage = createMemoryStorage({
      [PALETTE_RECENTS_KEY]: JSON.stringify(validPanels.slice(0, MAX_RECENTS)),
    });
    addPaletteRecent("settings", storage); // settings is already in the list, should move to front
    expect(readPaletteRecents(storage).length).toBe(MAX_RECENTS);
    expect(readPaletteRecents(storage)[0]).toBe("settings");
  });

  it("clearPaletteRecents removes the key", () => {
    const storage = createMemoryStorage({ [PALETTE_RECENTS_KEY]: JSON.stringify(["landscape"]) });
    clearPaletteRecents(storage);
    expect(storage.getItem(PALETTE_RECENTS_KEY)).toBeNull();
  });

  it("clearPaletteRecents does not throw when storage fails", () => {
    const failingStorage = {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => { throw new Error("denied"); },
    };
    expect(() => clearPaletteRecents(failingStorage)).not.toThrow();
  });
});