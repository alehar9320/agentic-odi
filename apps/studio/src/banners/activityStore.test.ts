import { describe, it, expect, vi } from "vitest";
import {
  appendNotice,
  recordNotice,
  dismissNotice,
  deleteNotice,
  groupNoticesByDay,
  severityLabel,
  type NoticeStore,
} from "./activityStore";
import { MAX_NOTICES, type StoredNotice } from "../bff/store/types";

const EMPTY_ACTIVITY_STATE = { notices: [] as StoredNotice[] };

function makeNotice(overrides: Partial<StoredNotice> = {}): Omit<StoredNotice, "id" | "dismissed" | "at"> {
  return {
    severity: "info",
    title: "Test notice",
    detail: "Something happened",
    context: null,
    ...overrides,
  };
}

describe("recordNotice", () => {
  it("adds a notice to empty state", () => {
    const state = recordNotice(EMPTY_ACTIVITY_STATE, makeNotice());
    expect(state.notices).toHaveLength(1);
    expect(state.notices[0].title).toBe("Test notice");
    expect(state.notices[0].dismissed).toBe(false);
    expect(state.notices[0].id).toBeDefined();
    expect(state.notices[0].at).toBeDefined();
  });

  it("prepends new notices (newest first)", () => {
    let state = recordNotice(EMPTY_ACTIVITY_STATE, makeNotice({ title: "First" }));
    state = recordNotice(state, makeNotice({ title: "Second" }));
    expect(state.notices).toHaveLength(2);
    expect(state.notices[0].title).toBe("Second");
    expect(state.notices[1].title).toBe("First");
  });

  it("caps at MAX_NOTICES (200)", () => {
    let state = EMPTY_ACTIVITY_STATE;
    for (let i = 0; i < 210; i++) {
      state = recordNotice(state, makeNotice({ title: `Notice ${i}` }));
    }
    expect(state.notices).toHaveLength(200);
    expect(state.notices[0].title).toBe("Notice 209");
    expect(state.notices[199].title).toBe("Notice 10");
  });

  it("dedupes same severity, title, detail within 60s", () => {
    const baseTime = Date.now();
    let state = recordNotice(EMPTY_ACTIVITY_STATE, makeNotice({ title: "Duplicate" }), baseTime);
    state = recordNotice(state, makeNotice({ title: "Duplicate" }), baseTime + 1000);
    expect(state.notices).toHaveLength(1);
  });

  it("allows duplicate after 60s window", () => {
    const baseTime = Date.now();
    let state = recordNotice(EMPTY_ACTIVITY_STATE, makeNotice({ title: "Duplicate" }), baseTime);
    state = recordNotice(state, makeNotice({ title: "Duplicate" }), baseTime + 61_000);
    expect(state.notices).toHaveLength(2);
  });

  it("does not dedupe different severity", () => {
    const baseTime = Date.now();
    let state = recordNotice(EMPTY_ACTIVITY_STATE, makeNotice({ severity: "info", title: "Same" }), baseTime);
    state = recordNotice(state, makeNotice({ severity: "warning", title: "Same" }), baseTime + 1000);
    expect(state.notices).toHaveLength(2);
  });

  it("does not dedupe different title", () => {
    const baseTime = Date.now();
    let state = recordNotice(EMPTY_ACTIVITY_STATE, makeNotice({ title: "First" }), baseTime);
    state = recordNotice(state, makeNotice({ title: "Second" }), baseTime + 1000);
    expect(state.notices).toHaveLength(2);
  });

  it("does not dedupe different detail", () => {
    const baseTime = Date.now();
    let state = recordNotice(EMPTY_ACTIVITY_STATE, makeNotice({ detail: "First" }), baseTime);
    state = recordNotice(state, makeNotice({ detail: "Second" }), baseTime + 1000);
    expect(state.notices).toHaveLength(2);
  });
});

describe("appendNotice", () => {
  it("persists a new notice and skips a duplicate inside the dedupe window", async () => {
    const putNotice = vi.fn().mockResolvedValue(undefined);
    const deleteNotice = vi.fn().mockResolvedValue(undefined);
    const listNotices = vi.fn().mockResolvedValue([] as StoredNotice[]);
    const store: NoticeStore = { listNotices, putNotice, deleteNotice };
    const base = Date.now();

    await appendNotice(store, makeNotice({ title: "Saved" }), base);
    expect(putNotice).toHaveBeenCalledTimes(1);
    const saved = putNotice.mock.calls[0][0] as StoredNotice;

    listNotices.mockResolvedValue([saved]);
    await appendNotice(store, makeNotice({ title: "Saved" }), base + 1000);
    expect(putNotice).toHaveBeenCalledTimes(1);
    expect(deleteNotice).not.toHaveBeenCalled();
  });

  it("keeps the persisted history capped at 200 entries and deletes the oldest", async () => {
    const saved = new Map<string, StoredNotice>();
    const store: NoticeStore = {
      listNotices: async () =>
        [...saved.values()].sort((left, right) => right.at.localeCompare(left.at)),
      putNotice: async (notice) => {
        saved.set(notice.id, notice);
      },
      deleteNotice: async (id) => {
        saved.delete(id);
      },
    };
    const base = 1_700_000_000_000;
    for (let index = 0; index <= MAX_NOTICES; index += 1) {
      await appendNotice(store, makeNotice({ title: `Notice ${index}` }), base + index * 1000);
    }

    const all = await store.listNotices();
    expect(all).toHaveLength(MAX_NOTICES);
    expect(all[0].title).toBe("Notice 200");
    expect(all[all.length - 1].title).toBe("Notice 1");
  });
});

describe("dismissNotice", () => {
  it("marks notice as dismissed", () => {
    let state = recordNotice(EMPTY_ACTIVITY_STATE, makeNotice({ id: "test-id" }));
    state = dismissNotice(state, state.notices[0].id);
    expect(state.notices[0].dismissed).toBe(true);
  });

  it("does nothing for unknown id", () => {
    let state = recordNotice(EMPTY_ACTIVITY_STATE, makeNotice());
    state = dismissNotice(state, "unknown-id");
    expect(state.notices[0].dismissed).toBe(false);
  });
});

describe("deleteNotice", () => {
  it("removes notice from history", () => {
    let state = recordNotice(EMPTY_ACTIVITY_STATE, makeNotice());
    const id = state.notices[0].id;
    state = deleteNotice(state, id);
    expect(state.notices).toHaveLength(0);
  });
});

describe("groupNoticesByDay", () => {
  it("groups notices by day", () => {
    const now = new Date();
    const yesterday = new Date(now.getTime() - 86_400_000);
    const notices: StoredNotice[] = [
      { id: "1", severity: "info", title: "Today", detail: "a", context: null, at: now.toISOString(), dismissed: false },
      { id: "2", severity: "info", title: "Yesterday", detail: "b", context: null, at: yesterday.toISOString(), dismissed: false },
    ];
    const groups = groupNoticesByDay(notices);
    expect(groups).toHaveLength(2);
    expect(groups[0].items).toHaveLength(1);
    expect(groups[1].items).toHaveLength(1);
  });

  it("returns empty array for no notices", () => {
    expect(groupNoticesByDay([])).toEqual([]);
  });
});

describe("severityLabel", () => {
  it("capitalizes severity", () => {
    expect(severityLabel("critical")).toBe("Critical");
    expect(severityLabel("warning")).toBe("Warning");
    expect(severityLabel("info")).toBe("Info");
    expect(severityLabel("success")).toBe("Success");
  });
});