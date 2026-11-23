// The palette index: one item per command or uncovered panel, ranked deterministically.
import { describe, expect, it } from "vitest";

import { STUDIO_COMMANDS } from "./commands";
import {
  buildPaletteItems,
  DEFAULT_PALETTE_SOURCES,
  PANEL_GROUP,
  type PalettePanel,
  type PaletteSources,
} from "./palette";

const sources: PaletteSources = {
  commands: [
    {
      id: "records",
      name: "/records",
      label: "Records",
      description: "Everything the store holds.",
      category: "Explore",
      keywords: ["table"],
    },
    {
      id: "landscape",
      name: "/landscape",
      label: "Where to focus",
      description: "Every outcome scored.",
      category: "Explore",
      keywords: ["records", "scores"],
    },
    {
      id: "brief",
      name: "/brief",
      label: "Decision brief",
      description: "The document a review reads.",
      category: "Act",
      keywords: [],
    },
  ],
  panels: [
    { id: "records", label: "Records", blurb: "Everything stored." },
    { id: "catchup", label: "What changed", blurb: "Signals since your last visit." },
  ],
};

describe("palette items", () => {
  it("returns nothing for an empty or whitespace query", () => {
    expect(buildPaletteItems("", sources)).toEqual([]);
    expect(buildPaletteItems("   ", sources)).toEqual([]);
  });

  it("ranks an exact title above a keyword-only hit", () => {
    const ids = buildPaletteItems("records", sources).map((item) => item.id);
    expect(ids).toEqual(["command:records", "command:landscape"]);
  });

  it("ranks an exact title, then a title prefix, then a substring", () => {
    // Rank must outrank group order: the exact hit sits in the last group, the
    // prefix hit in the second-to-last, and the substring hit in the first.
    const ranks: PaletteSources = {
      commands: [
        {
          id: "brief",
          name: "/brief",
          label: "Brief",
          description: "",
          category: "Studio",
        },
        {
          id: "capture",
          name: "/capture",
          label: "Brief the team",
          description: "",
          category: "Act",
        },
        {
          id: "help",
          name: "/help",
          label: "Help",
          description: "Where the brief lives.",
          category: "Start",
        },
      ],
      panels: [],
    };

    expect(buildPaletteItems("brief", ranks).map((item) => item.id)).toEqual([
      "command:brief",
      "command:capture",
      "command:help",
    ]);
  });

  it("ignores case, surrounding space, and a leading slash", () => {
    const ids = buildPaletteItems("  /RECORDS ", sources).map((item) => item.id);
    expect(ids).toEqual(["command:records", "command:landscape"]);
  });

  it("breaks ties by group order and then by registry order", () => {
    // Every title contains "e" and none starts with it, so all three tie on
    // rank: Explore must come before Act, and Act keeps its registry order.
    const tie: PaletteSources = {
      commands: [
        { id: "brief", name: "/brief", label: "Decision brief", description: "", category: "Act" },
        {
          id: "records",
          name: "/records",
          label: "Records",
          description: "",
          category: "Explore",
        },
        {
          id: "capture",
          name: "/capture",
          label: "Add what you heard",
          description: "",
          category: "Act",
        },
      ],
      panels: [],
    };

    const items = buildPaletteItems("e", tie);
    expect(items.map((item) => item.id)).toEqual([
      "command:records",
      "command:brief",
      "command:capture",
    ]);
  });

  it("keeps a disabled item and explains why", () => {
    const gated: PaletteSources = {
      commands: [
        {
          id: "impact",
          name: "/impact",
          label: "Simulate a bet",
          description: "Ask the studio to simulate a bet.",
          category: "Act",
          enabled: false,
          disabledReason: "Connect a model first",
        },
      ],
      panels: [],
    };

    const [item] = buildPaletteItems("simulate", gated);
    expect(item.enabled).toBe(false);
    expect(item.disabledReason).toBe("Connect a model first");
  });

  it("shows a duplicated id once", () => {
    const twice: PaletteSources = {
      commands: [
        { id: "home", name: "/home", label: "Go home", description: "", category: "Start" },
        { id: "home", name: "/home", label: "Go home", description: "", category: "Start" },
      ],
      panels: [],
    };

    expect(buildPaletteItems("home", twice)).toHaveLength(1);
  });
});

describe("palette index over the real registries", () => {
  const all = DEFAULT_PALETTE_SOURCES;

  it("represents every registered command exactly once", () => {
    for (const command of STUDIO_COMMANDS) {
      const hits = buildPaletteItems(command.label, all).filter(
        (item) => item.id === `command:${command.id}`,
      );
      expect(hits, command.id).toHaveLength(1);
    }
  });

  it("does not duplicate a panel that a command already reaches", () => {
    const ids = buildPaletteItems("settings", all).map((item) => item.id);
    expect(ids).toContain("command:settings");
    expect(ids).not.toContain("panel:settings");
  });

  it("indexes panels no command reaches", () => {
    const items = buildPaletteItems("schedule", all);
    expect(items.map((item) => item.id)).toContain("panel:schedule");
    const catchup = buildPaletteItems("what changed", all).find(
      (item) => item.id === "panel:catchup",
    );
    expect(catchup?.group).toBe(PANEL_GROUP);
    expect(catchup?.destination).toEqual({ kind: "panel", panelId: "catchup" });
  });

  it("never yields the same id twice for a query that matches many items", () => {
    const ids = buildPaletteItems("a", all).map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("is stable across identical calls", () => {
    const first = buildPaletteItems("o", all).map((item) => item.id);
    const second = buildPaletteItems("o", all).map((item) => item.id);
    expect(second).toEqual(first);
  });

  it("exposes panels as the minimal shape the index needs", () => {
    const panel: PalettePanel = all.panels[0];
    expect(Object.keys(panel)).toEqual(expect.arrayContaining(["id", "label", "blurb"]));
  });
});
