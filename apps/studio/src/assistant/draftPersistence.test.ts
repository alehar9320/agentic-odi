import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  DRAFT_TTL_MS,
  MAX_DRAFT_CHARS,
  MAX_SAVED_DRAFTS,
  STUDIO_DRAFTS_KEY,
  clearSavedDraft,
  draftSlotKey,
  readSavedDraft,
  writeSavedDraft,
} from "./draftPersistence";

describe("draftPersistence", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("maps empty conversationId to 'new' and stores/clears drafts per slot", () => {
    expect(draftSlotKey(null)).toBe("new");
    expect(draftSlotKey("  ")).toBe("new");
    expect(draftSlotKey("c-1")).toBe("c-1");

    const now = Date.UTC(2026, 10, 30, 12, 0, 0);
    writeSavedDraft(null, "Unsent intro question", now);
    writeSavedDraft("c-1", "Follow-up on O-1", now);

    expect(readSavedDraft(null, now)).toEqual({
      text: "Unsent intro question",
      savedAt: "2026-11-30T12:00:00.000Z",
    });
    expect(readSavedDraft("c-1", now)?.text).toBe("Follow-up on O-1");

    writeSavedDraft(null, "   ", now);
    expect(readSavedDraft(null, now)).toBeNull();
    expect(readSavedDraft("c-1", now)?.text).toBe("Follow-up on O-1");

    clearSavedDraft("c-1", now);
    expect(readSavedDraft("c-1", now)).toBeNull();
  });

  it("expires drafts older than DRAFT_TTL_MS", () => {
    const start = Date.UTC(2026, 10, 1, 12, 0, 0);
    writeSavedDraft("c-old", "Stale draft", start);

    expect(readSavedDraft("c-old", start + DRAFT_TTL_MS - 1)?.text).toBe("Stale draft");
    expect(readSavedDraft("c-old", start + DRAFT_TTL_MS + 1)).toBeNull();
  });

  it("keeps at most MAX_SAVED_DRAFTS most recent slots and caps draft length at MAX_DRAFT_CHARS", () => {
    const base = Date.UTC(2026, 10, 30, 12, 0, 0);
    for (let i = 0; i < MAX_SAVED_DRAFTS + 5; i += 1) {
      writeSavedDraft(`c-${i}`, `Draft ${i}`, base + i * 1000);
    }
    const later = base + (MAX_SAVED_DRAFTS + 5) * 1000;
    expect(readSavedDraft("c-0", later)).toBeNull();
    expect(readSavedDraft("c-4", later)).toBeNull();
    expect(readSavedDraft(`c-${MAX_SAVED_DRAFTS + 4}`, later)?.text).toBe(
      `Draft ${MAX_SAVED_DRAFTS + 4}`,
    );

    const oversized = "x".repeat(MAX_DRAFT_CHARS + 50);
    writeSavedDraft("c-big", oversized, later);
    expect(readSavedDraft("c-big", later)?.text).toHaveLength(MAX_DRAFT_CHARS);
  });

  it("handles corrupt JSON and throwing localStorage gracefully", () => {
    window.localStorage.setItem(STUDIO_DRAFTS_KEY, "{not valid json");
    expect(readSavedDraft("c-1")).toBeNull();

    const proto = Object.getPrototypeOf(window.localStorage) as Storage;
    const getSpy = vi.spyOn(proto, "getItem").mockImplementation(() => {
      throw new Error("storage disabled");
    });
    const setSpy = vi.spyOn(proto, "setItem").mockImplementation(() => {
      throw new Error("quota exceeded");
    });
    expect(() => writeSavedDraft("c-1", "Hello")).not.toThrow();
    expect(readSavedDraft("c-1")).toBeNull();
    getSpy.mockRestore();
    setSpy.mockRestore();
  });
});
