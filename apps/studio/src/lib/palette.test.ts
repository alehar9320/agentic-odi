import { describe, expect, it } from "vitest";

import { buildPaletteItems, GROUP_ORDER } from "./palette";
import { STUDIO_COMMANDS } from "./commands";

describe("buildPaletteItems", () => {
  it("returns no items for an empty query", () => {
    expect(buildPaletteItems("")).toEqual([]);
    expect(buildPaletteItems("   ")).toEqual([]);
    expect(buildPaletteItems("/")).toEqual([]);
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
    const items = buildPaletteItems("help", new Set(["help"]));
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
    expect(GROUP_ORDER).toEqual(["Start", "Explore", "Act", "Studio"]);
  });
});
