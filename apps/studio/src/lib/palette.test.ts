import { describe, expect, it } from "vitest";

import {
  GROUP_ORDER,
  buildPaletteItems,
  groupPaletteItems,
  paletteOptionId,
  threadPaletteItems,
} from "./palette";
import { STUDIO_COMMANDS } from "./commands";

describe("buildPaletteItems", () => {
  it("returns all commands for an empty query without recents", () => {
    const items = buildPaletteItems("");
    expect(items.length).toBeGreaterThan(0);
    const ids = items.map((item) => item.id);
    expect(ids).toContain("help");
    expect(ids).toContain("landscape");
  });

  it("returns all commands for whitespace-only query without recents (palette opened)", () => {
    const items1 = buildPaletteItems("   ");
    expect(items1.length).toBeGreaterThan(0);
    const items2 = buildPaletteItems("/");
    expect(items2.length).toBeGreaterThan(0);
  });

  it("returns recents group for empty query with recents", () => {
    const items = buildPaletteItems("", ["landscape", "records"]);
    expect(items.length).toBe(2);
    expect(items[0].group).toBe("Recents");
    expect(items[0].id).toBe("landscape");
    expect(items[0].title).toBe("Landscape");
    expect(items[0].destination).toEqual({ kind: "panel", panel: "landscape" });
    expect(items[1].id).toBe("records");
    expect(items[1].title).toBe("Records");
  });

  it("recents have no keywords and are enabled", () => {
    const items = buildPaletteItems("", ["landscape"]);
    expect(items[0].keywords).toEqual([]);
    expect(items[0].enabled).toBe(true);
  });

  it("ranks an exact match first", () => {
    const items = buildPaletteItems("help");
    expect(items.length).toBeGreaterThan(0);
    expect(items[0].id).toBe("help");
    expect(items[0].title).toBe("Help");
  });

  it("matches on keywords as well as titles", () => {
    const ids = buildPaletteItems("verdict").map((item) => item.id);
    expect(ids).toContain("segments");
  });

  it("orders prefix matches by registry order", () => {
    const items = buildPaletteItems("job");
    const prefixed = items.map((item) => item.id).filter((id) =>
      id.startsWith("job"),
    );
    expect(prefixed).toEqual(["jobs", "jobmap"]);
  });

  it("returns every registered command exactly once", () => {
    const items = buildPaletteItems("e");
    const ids = items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("can reach each registered command by its own id", () => {
    for (const command of STUDIO_COMMANDS) {
      const items = buildPaletteItems(command.id);
      expect(items[0].id).toBe(command.id);
      expect(items[0].enabled).toBe(true);
    }
  });

  it("marks command destinations and panel destinations distinctly", () => {
    const help = buildPaletteItems("help")[0];
    expect(help.destination).toEqual({ kind: "command", name: "/help" });

    const landscape = buildPaletteItems("landscape")[0];
    expect(landscape.destination).toEqual({
      kind: "panel",
      panel: "landscape",
    });
  });

  it("breaks score ties by group order then registry order", () => {
    const items = buildPaletteItems("t");
    const groups = items.map((item) => item.group);
    const rankedGroups = [...groups].sort(
      (a, b) => GROUP_ORDER.indexOf(a) - GROUP_ORDER.indexOf(b),
    );
    expect(groups).toEqual(rankedGroups);
    const exploreItems = items.filter((item) => item.group === "Explore");
    expect(exploreItems.map((item) => item.id)).toEqual([
      "jobs",
      "dashboard",
      "landscape",
      "jobmap",
      "segments",
      "evidence",
      "records",
    ]);
  });

  it("preserves disabled items with a human-readable reason", () => {
    const items = buildPaletteItems("help", [], new Set(["help"]));
    const help = items.find((item) => item.id === "help");
    expect(help).toBeDefined();
    expect(help?.enabled).toBe(false);
    expect(typeof help?.disabledReason).toBe("string");
    expect(help?.disabledReason!.length).toBeGreaterThan(0);
  });

  it("does not duplicate item ids", () => {
    const items = buildPaletteItems("a");
    const ids = items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("exposes a stable GROUP_ORDER", () => {
    expect(GROUP_ORDER).toEqual([
      "Recents",
      "Threads",
      "Start",
      "Explore",
      "Act",
      "Studio",
    ]);
  });

  it("recents group appears first when present with query results", () => {
    const items = buildPaletteItems("land", ["landscape", "records"]);
    const groups = items.map((item) => item.group);
    const recentsIndex = groups.indexOf("Recents");
    const exploreIndex = groups.indexOf("Explore");
    expect(recentsIndex).toBeLessThan(exploreIndex);
  });
});

describe("groupPaletteItems / paletteOptionId", () => {
  it("groups in GROUP_ORDER and matches the option ids the overlay renders", () => {
    const items = buildPaletteItems("");
    const groups = groupPaletteItems(items).map(([group]) => group);
    const ranks = groups.map((group) => GROUP_ORDER.indexOf(group));
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));

    const [firstGroup] = groupPaletteItems(items)[0];
    expect(paletteOptionId("list", items, 0)).toBe(
      `list-option-${firstGroup}-0`,
    );
  });

  it("returns undefined when there is no active item", () => {
    expect(paletteOptionId("list", [], 0)).toBeUndefined();
  });
});

describe("threadPaletteItems (#736)", () => {
  const threads = [
    { id: "c-1", title: "Propagate secrets" },
    { id: "c-2", title: "Interview notes" },
    { id: "c-3", title: "   " },
  ];

  it("lists every thread under Threads, naming an empty one", () => {
    const items = threadPaletteItems("", threads);
    expect(items.map((item) => item.title)).toEqual([
      "Propagate secrets",
      "Interview notes",
      "New conversation",
    ]);
    expect(items.every((item) => item.group === "Threads")).toBe(true);
    expect(items[0].destination).toEqual({ kind: "thread", conversationId: "c-1" });
  });

  it("matches on the title, not the id", () => {
    expect(threadPaletteItems("interview", threads).map((item) => item.id)).toEqual([
      "thread-c-2",
    ]);
    expect(threadPaletteItems("c-1", threads)).toEqual([]);
  });

  it("labels the thread already on the mainstage", () => {
    const [current, other] = threadPaletteItems("", threads, "c-1");
    expect(current.description).toBe("Current thread");
    expect(other.description).toBe("Recent thread");
  });

  it("caps the rows so the commands stay reachable", () => {
    const many = Array.from({ length: 9 }, (_, index) => ({
      id: `c-${index}`,
      title: `Thread ${index}`,
    }));
    expect(threadPaletteItems("", many)).toHaveLength(6);
  });
});
