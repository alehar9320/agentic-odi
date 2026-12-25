import { describe, it, expect } from "vitest";
import {
  isMacPlatform,
  formatShortcutKeys,
  formatShortcut,
  DESKTOP_SHORTCUTS,
  getShortcutById,
  shortcutHint,
} from "./shortcuts";

describe("shortcuts registry", () => {
  describe("isMacPlatform", () => {
    it("detects Mac platforms from explicit strings", () => {
      expect(isMacPlatform("MacIntel")).toBe(true);
      expect(isMacPlatform("MacPPC")).toBe(true);
      expect(isMacPlatform("iPhone")).toBe(true);
      expect(isMacPlatform("iPad")).toBe(true);
      expect(isMacPlatform("iPod")).toBe(true);
      expect(isMacPlatform("macOS")).toBe(true);
    });

    it("detects non-Mac platforms from explicit strings", () => {
      expect(isMacPlatform("Win32")).toBe(false);
      expect(isMacPlatform("Win64")).toBe(false);
      expect(isMacPlatform("Linux x86_64")).toBe(false);
      expect(isMacPlatform("FreeBSD")).toBe(false);
    });
  });

  describe("formatShortcutKeys", () => {
    it("formats keys for Mac", () => {
      expect(formatShortcutKeys(["Mod", "K"], true)).toEqual(["⌘", "K"]);
      expect(formatShortcutKeys(["Mod", "Shift", "O"], true)).toEqual(["⌘", "⇧", "O"]);
      expect(formatShortcutKeys(["Alt", "Escape"], true)).toEqual(["⌥", "Esc"]);
      expect(formatShortcutKeys(["/"], true)).toEqual(["/"]);
    });

    it("formats keys for non-Mac", () => {
      expect(formatShortcutKeys(["Mod", "K"], false)).toEqual(["Ctrl", "K"]);
      expect(formatShortcutKeys(["Mod", "Shift", "O"], false)).toEqual(["Ctrl", "Shift", "O"]);
      expect(formatShortcutKeys(["Alt", "Escape"], false)).toEqual(["Alt", "Esc"]);
      expect(formatShortcutKeys(["/"], false)).toEqual(["/"]);
    });
  });

  describe("formatShortcut", () => {
    it("formats combined shortcuts for Mac", () => {
      expect(formatShortcut(["Mod", "K"], true)).toBe("⌘K");
      expect(formatShortcut(["Mod", "Shift", "O"], true)).toBe("⌘⇧O");
      expect(formatShortcut(["Mod", "."], true)).toBe("⌘.");
      expect(formatShortcut(["Mod", ","], true)).toBe("⌘,");
      expect(formatShortcut(["Escape"], true)).toBe("Esc");
    });

    it("formats combined shortcuts for non-Mac", () => {
      expect(formatShortcut(["Mod", "K"], false)).toBe("Ctrl+K");
      expect(formatShortcut(["Mod", "Shift", "O"], false)).toBe("Ctrl+Shift+O");
      expect(formatShortcut(["Mod", "."], false)).toBe("Ctrl+.");
      expect(formatShortcut(["Mod", ","], false)).toBe("Ctrl+,");
      expect(formatShortcut(["Escape"], false)).toBe("Esc");
    });
  });

  describe("DESKTOP_SHORTCUTS and lookups", () => {
    it("has unique IDs for all shortcuts", () => {
      const ids = DESKTOP_SHORTCUTS.map((s) => s.id);
      const uniqueIds = new Set(ids);
      expect(uniqueIds.size).toBe(ids.length);
    });

    it("contains required categories and core shortcuts", () => {
      const categories = new Set(DESKTOP_SHORTCUTS.map((s) => s.category));
      expect(categories).toContain("Navigation");
      expect(categories).toContain("Conversation");
      expect(categories).toContain("Workspace");

      expect(getShortcutById("palette")).toBeDefined();
      expect(getShortcutById("new-thread")).toBeDefined();
      expect(getShortcutById("prev-lens")).toBeDefined();
    });

    it("gets shortcut by ID correctly", () => {
      const shortcut = getShortcutById("palette");
      expect(shortcut).toEqual({
        id: "palette",
        label: "Open command palette",
        category: "Navigation",
        keys: ["Mod", "K"],
      });
      expect(getShortcutById("non-existent")).toBeUndefined();
    });

    it("returns shortcut hints correctly", () => {
      expect(shortcutHint("palette", true)).toBe("⌘K");
      expect(shortcutHint("palette", false)).toBe("Ctrl+K");
      expect(shortcutHint("non-existent", true)).toBe("");
    });
  });
});
