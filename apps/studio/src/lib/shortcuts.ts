export type ShortcutCategory = "Navigation" | "Conversation" | "Workspace";

export interface DesktopShortcut {
  id: string;
  label: string;
  category: ShortcutCategory;
  keys: string[];
}

export function isMacPlatform(platform?: string): boolean {
  if (platform !== undefined) {
    return /mac|iphone|ipad|ipod/i.test(platform);
  }
  if (typeof navigator === "undefined") {
    return false;
  }
  const navPlatform =
    (navigator as Navigator & { userAgentData?: { platform?: string } }).userAgentData?.platform ??
    navigator.platform ??
    navigator.userAgent ??
    "";
  return /mac|iphone|ipad|ipod/i.test(navPlatform);
}

export function formatShortcutKeys(keys: readonly string[], mac?: boolean): string[] {
  const isMac = mac ?? isMacPlatform();
  return keys.map((key) => {
    switch (key) {
      case "Mod":
        return isMac ? "⌘" : "Ctrl";
      case "Shift":
        return isMac ? "⇧" : "Shift";
      case "Alt":
        return isMac ? "⌥" : "Alt";
      case "Escape":
        return "Esc";
      default:
        return key;
    }
  });
}

export function formatShortcut(keys: readonly string[], mac?: boolean): string {
  const isMac = mac ?? isMacPlatform();
  const formatted = formatShortcutKeys(keys, isMac);
  if (isMac) {
    return formatted.join("");
  }
  return formatted.join("+");
}

export const DESKTOP_SHORTCUTS: readonly DesktopShortcut[] = [
  // Navigation
  {
    id: "palette",
    label: "Open command palette",
    category: "Navigation",
    keys: ["Mod", "K"],
  },
  {
    id: "search",
    label: "Search everything",
    category: "Navigation",
    keys: ["Mod", "Shift", "F"],
  },
  {
    id: "toggle-left",
    label: "Toggle navigation sidebar",
    category: "Navigation",
    keys: ["Mod", "B"],
  },
  {
    id: "toggle-right",
    label: "Toggle details panel",
    category: "Navigation",
    keys: ["Mod", "."],
  },
  {
    id: "focus-mode",
    label: "Toggle focus mode",
    category: "Navigation",
    keys: ["Mod", "Shift", "\\"],
  },
  {
    id: "settings",
    label: "Open settings",
    category: "Navigation",
    keys: ["Mod", ","],
  },
  {
    id: "shortcuts",
    label: "Show keyboard shortcuts",
    category: "Navigation",
    keys: ["Mod", "/"],
  },
  {
    id: "shortcuts-outside-field",
    label: "Show keyboard shortcuts (outside a field)",
    category: "Navigation",
    keys: ["?"],
  },
  // Conversation
  {
    id: "new-thread",
    label: "Start a new thread",
    category: "Conversation",
    keys: ["Mod", "Shift", "O"],
  },
  {
    id: "find",
    label: "Find in conversation",
    category: "Conversation",
    keys: ["Mod", "F"],
  },
  {
    id: "slash",
    label: "Open slash commands",
    category: "Conversation",
    keys: ["/"],
  },
  {
    id: "export",
    label: "Export conversation as Markdown",
    category: "Conversation",
    keys: ["Mod", "Shift", "E"],
  },
  {
    id: "escape",
    label: "Stop reply, close panel, or focus composer",
    category: "Conversation",
    keys: ["Escape"],
  },
  // Workspace
  {
    id: "prev-lens",
    label: "Previous workspace view",
    category: "Workspace",
    keys: ["Mod", "["],
  },
  {
    id: "next-lens",
    label: "Next workspace view",
    category: "Workspace",
    keys: ["Mod", "]"],
  },
];

export function getShortcutById(id: string): DesktopShortcut | undefined {
  return DESKTOP_SHORTCUTS.find((s) => s.id === id);
}

export function shortcutHint(id: string, mac?: boolean): string {
  const shortcut = getShortcutById(id);
  if (!shortcut) return "";
  return formatShortcut(shortcut.keys, mac);
}
