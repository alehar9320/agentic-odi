import { describe, expect, it } from "vitest";

import {
  NOTICE_CAP,
  dismissNotice,
  groupNoticesByDay,
  markAllRead,
  mergeNotices,
  recordNotice,
  unreadCount,
} from "./recorder";
import type { Notice, NoticeInput } from "./types";

function input(overrides: Partial<NoticeInput> = {}): NoticeInput {
  return {
    severity: "info",
    title: "The sidecar isn't running.",
    detail: "Live data is frozen until it comes back.",
    context: "Banner: sidecar-down",
    at: 1_700_000_000_000,
    ...overrides,
  };
}

describe("recordNotice", () => {
  it("records a notice, newest first", () => {
    let list: Notice[] = [];
    list = recordNotice(list, input({ title: "First", at: 1_000 }));
    list = recordNotice(list, input({ title: "Second", at: 2_000 }));

    expect(list.map((notice) => notice.title)).toEqual(["Second", "First"]);
    expect(list[0].read).toBe(false);
    expect(list[0].id).toBeTruthy();
  });

  it("dedupes the same statement raised twice inside the window", () => {
    let list: Notice[] = [];
    list = recordNotice(list, input({ at: 1_000 }));
    list = recordNotice(list, input({ at: 1_000 + 30_000 }));

    expect(list).toHaveLength(1);
  });

  it("keeps a repeat raised outside the window", () => {
    let list: Notice[] = [];
    list = recordNotice(list, input({ at: 1_000 }));
    list = recordNotice(list, input({ at: 1_000 + 61_000 }));

    expect(list).toHaveLength(2);
  });

  it("treats a different severity as a different fact", () => {
    let list: Notice[] = [];
    list = recordNotice(list, input({ severity: "info", at: 1_000 }));
    list = recordNotice(list, input({ severity: "critical", at: 1_000 }));

    expect(list).toHaveLength(2);
  });

  it("caps the history and drops the oldest", () => {
    let list: Notice[] = [];
    for (let index = 0; index < NOTICE_CAP + 5; index += 1) {
      list = recordNotice(
        list,
        input({ title: `Notice ${index}`, detail: `body ${index}`, at: 1_000 + index * 100 }),
      );
    }

    expect(list).toHaveLength(NOTICE_CAP);
    expect(list[0].title).toBe(`Notice ${NOTICE_CAP + 4}`);
    expect(list.some((notice) => notice.title === "Notice 0")).toBe(false);
  });
});

describe("recordNotice ids", () => {
  it("never reuses a restored id after a reload", () => {
    // A counter that restarts at zero on every page load would hand out
    // `notice-1` again while the restored history still holds it, and one id
    // shared by two rows means dismissing one removes both.
    const restored: Notice[] = [
      {
        id: "notice-1",
        severity: "info",
        title: "Restored",
        detail: "",
        context: "Banner: offline",
        at: 1_000,
        read: true,
      },
    ];

    const next = recordNotice(restored, input({ at: 2_000 }));

    expect(next[0].id).not.toBe("notice-1");
    expect(next[0].id).not.toMatch(/^notice-\d+$/);
  });

  it("gives two notices raised in the same millisecond distinct ids", () => {
    let list: Notice[] = [];
    list = recordNotice(list, input({ title: "A", at: 1_000 }));
    list = recordNotice(list, input({ title: "B", at: 1_000 }));

    expect(list[0].id).not.toBe(list[1].id);
  });
});

describe("mergeNotices", () => {
  it("keeps a startup notice and the history it raced", () => {
    const startup = recordNotice([], input({ title: "Sidecar down", at: 2_000 }));
    const stored: Notice[] = [
      {
        id: "n-stored",
        severity: "warning",
        title: "Model unreachable",
        detail: "Retrying.",
        context: "Banner: model-offline",
        at: 1_000,
        read: false,
      },
    ];

    expect(mergeNotices(startup, stored).map((notice) => notice.title)).toEqual([
      "Sidecar down",
      "Model unreachable",
    ]);
  });

  it("keeps one row when the same id arrives from both sides", () => {
    const stored: Notice[] = [
      {
        id: "n-1",
        severity: "info",
        title: "Once",
        detail: "",
        context: "Banner: offline",
        at: 1_000,
        read: false,
      },
    ];

    const merged = mergeNotices(stored, stored);

    expect(merged).toHaveLength(1);
    expect(merged[0].title).toBe("Once");
  });

  it("caps the merged history and keeps the newest", () => {
    const stored: Notice[] = Array.from({ length: NOTICE_CAP }, (_, index) => ({
      id: `stored-${index}`,
      severity: "info" as const,
      title: `Stored ${index}`,
      detail: "",
      context: "Banner: offline",
      at: 1_000 + index,
      read: false,
    }));
    const startup = recordNotice([], input({ title: "Newest", at: 999_999 }));

    const merged = mergeNotices(startup, stored);

    expect(merged).toHaveLength(NOTICE_CAP);
    expect(merged[0].title).toBe("Newest");
  });

  it("returns the current list untouched when nothing was stored", () => {
    const startup = recordNotice([], input({ title: "Only", at: 1_000 }));

    expect(mergeNotices(startup, [])).toBe(startup);
  });
});

describe("dismissNotice", () => {
  it("removes one row and leaves its neighbours", () => {
    let list: Notice[] = [];
    list = recordNotice(list, input({ title: "A", at: 1_000 }));
    list = recordNotice(list, input({ title: "B", at: 2_000 }));

    list = dismissNotice(list, list[0].id);

    expect(list.map((notice) => notice.title)).toEqual(["A"]);
  });
});

describe("markAllRead and unreadCount", () => {
  it("counts unread rows and clears them without removing rows", () => {
    let list: Notice[] = [];
    list = recordNotice(list, input({ title: "A", at: 1_000 }));
    list = recordNotice(list, input({ title: "B", at: 2_000 }));
    expect(unreadCount(list)).toBe(2);

    list = markAllRead(list);
    expect(unreadCount(list)).toBe(0);
    expect(list).toHaveLength(2);
  });
});

describe("groupNoticesByDay", () => {
  it("groups by calendar day, newest day first, with a readable label", () => {
    const now = new Date("2026-11-13T12:00:00Z");
    let list: Notice[] = [];
    list = recordNotice(list, input({ title: "Old", at: now.getTime() - 3 * 86_400_000 }));
    list = recordNotice(list, input({ title: "New", at: now.getTime() }));

    const groups = groupNoticesByDay(list, now);

    expect(groups[0].label).toBe("Today");
    expect(groups[0].items.map((notice) => notice.title)).toEqual(["New"]);
    expect(groups[1].items.map((notice) => notice.title)).toEqual(["Old"]);
  });
});
