import type { WorkspacePanelId } from "../types";
import { STUDIO_COMMANDS } from "./commands";

/** The slash-command ids that run a command rather than open a panel. */
export const PALETTE_COMMAND_IDS = new Set([
  "help",
  "new",
  "home",
  "jobs",
  "start",
  "status",
  "impact",
]);

/**
 * Stable rank groups fall back to when score and registry order tie.
 * Order matches the first appearance of each category in STUDIO_COMMANDS.
 * "Recents" is prepended so it always appears first when present.
 */
export type PaletteGroup = string;

export const GROUP_ORDER: PaletteGroup[] = [
  "Recents",
  "Threads",
  "Conversations",
  "Start",
  "Explore",
  "Act",
  "Studio",
];

const groupRank = (group: PaletteGroup) => {
  const rank = GROUP_ORDER.indexOf(group);
  return rank === -1 ? GROUP_ORDER.length : rank;
};

/** A conversation that can be searched and jumped to via the palette. */
export interface PaletteConversation {
  id: string;
  title: string;
}

/** One searchable result the palette overlay can render. */
export interface PaletteItem {
  /** Stable id, either a slash command name or a panel id. */
  id: string;
  /** The heading this item groups under. */
  group: PaletteGroup;
  /** Human-readable label shown in the overlay. */
  title: string;
  /** Searchable words besides the title and id. */
  keywords: string[];
  /** Optional plain-language hint shown under the title. */
  description?: string;
  /** False when this destination cannot be opened right now. */
  enabled: boolean;
  /** Human-readable reason when `enabled` is false. */
  disabledReason?: string;
  /** Where selecting the item sends the user. */
  destination:
    | { kind: "command"; name: string }
    | { kind: "panel"; panel: WorkspacePanelId }
    | { kind: "thread"; conversationId: string }
    | { kind: "conversation"; id: string };
}

/**
 * The recent threads the palette lists above its commands (#736).
 *
 * A thread row opens the conversation itself, so the palette is one place for
 * "where was I" as well as "what can I open". Titles are what a person looks
 * for, so the query matches them and not the id; a thread with no title yet is
 * named the way the drawer names it.
 */
export function threadPaletteItems(
  query: string,
  threads: ReadonlyArray<{ id: string; title: string }>,
  currentId: string | null = null,
  limit = 6,
): PaletteItem[] {
  const term = query.trim().toLowerCase().replace(/^\//, "");
  const items: PaletteItem[] = [];
  for (const thread of threads) {
    const title = thread.title.trim() || "New conversation";
    if (term && !title.toLowerCase().includes(term)) {
      continue;
    }
    items.push({
      id: `thread-${thread.id}`,
      group: "Threads" as PaletteGroup,
      title,
      keywords: [],
      description: thread.id === currentId ? "Current thread" : "Recent thread",
      enabled: true,
      destination: { kind: "thread", conversationId: thread.id } as const,
    });
    if (items.length >= limit) {
      break;
    }
  }
  return items;
}

/**
 * Build the deterministic palette index for a query.
 *
 * Pure in `query`, `recents`, and `disabledReasons`: identical inputs always yield identical
 * output, in a stable order. When the query is empty, returns the recents group.
 * Disabled items are preserved (not filtered) and carry a reason, so the overlay can
 * still show them without letting the user open them. A disabled id with a missing
 * or blank reason throws instead of rendering an unlabelled dead item.
 */
export function buildPaletteItems(
  query: string,
  recents: ReadonlyArray<WorkspacePanelId> = [],
  disabledReasons: ReadonlyMap<string, string> = new Map(),
  conversations: ReadonlyArray<PaletteConversation> = [],
): PaletteItem[] {
  const trimmed = query.trim();
  // Empty or whitespace-only query (including just "/")
  if (!trimmed || trimmed === "/") {
    if (recents.length > 0) {
      return recents.map((panelId) => ({
        id: panelId,
        group: "Recents" as PaletteGroup,
        title: panelId.charAt(0).toUpperCase() + panelId.slice(1),
        keywords: [],
        enabled: true,
        destination: { kind: "panel", panel: panelId } as const,
      }));
    }
    // No recents: fall through to show all commands
  }
  
  const term = trimmed.toLowerCase().replace(/^\//, "");

  const entries: Array<{
    item: PaletteItem;
    score: number;
    index: number;
  }> = [];

  STUDIO_COMMANDS.forEach((command, commandIndex) => {
    const id = command.id;
    const plainId = id.replace(/^\//, "").toLowerCase();
    const title = command.label.toLowerCase();
    const haystack = [plainId, command.label, ...(command.keywords ?? [])]
      .join(" ")
      .toLowerCase();

    let score: number | null = null;
    if (plainId === term || title === term) {
      score = 0;
    } else if (plainId.startsWith(term) || title.startsWith(term)) {
      score = 1;
    } else if (haystack.includes(term)) {
      score = 2;
    }
    if (score === null) {
      return;
    }

    const isCommand = PALETTE_COMMAND_IDS.has(id);
    const reason = disabledReasons.get(id) ?? "";
    const itemDisabled = disabledReasons.has(id);
    if (itemDisabled && !reason.trim()) {
      throw new Error(`Missing disabled reason for palette item "${id}"`);
    }
    entries.push({
      item: {
        id,
        group: command.category,
        title: command.label,
        keywords: command.keywords ?? [],
        enabled: !itemDisabled,
        ...(itemDisabled ? { disabledReason: reason } : {}),
        destination: isCommand
          ? { kind: "command", name: command.name }
          : { kind: "panel", panel: id as WorkspacePanelId },
      },
      score,
      index: commandIndex,
    });
  });

  if (trimmed && trimmed !== "/") {
    const matchedConversations: Array<{
      item: PaletteItem;
      score: number;
      index: number;
    }> = [];

    conversations.forEach((conv, convIndex) => {
      const label = conv.title.trim() || "Untitled conversation";
      const labelLower = label.toLowerCase();
      let score: number | null = null;
      if (labelLower === term) {
        score = 0;
      } else if (labelLower.startsWith(term)) {
        score = 1;
      } else if (labelLower.includes(term)) {
        score = 2;
      }
      if (score === null) {
        return;
      }

      matchedConversations.push({
        item: {
          id: `conversation:${conv.id}`,
          group: "Conversations",
          title: label,
          keywords: [],
          enabled: true,
          destination: { kind: "conversation", id: conv.id },
        },
        score,
        index: convIndex,
      });
    });

    matchedConversations.sort(
      (a, b) => a.score - b.score || a.index - b.index,
    );

    const cappedConversations = matchedConversations.slice(0, 8);
    entries.push(...cappedConversations);
  }

  entries.sort(
    (a, b) =>
      a.score - b.score ||
      groupRank(a.item.group) - groupRank(b.item.group) ||
      a.index - b.index,
  );

  return entries.map((entry) => entry.item);
}
/**
 * The items grouped under their headings, in the one order the overlay renders.
 *
 * Groups appear in the order their best-ranked item sits in the flat sequence,
 * so flattening the displayed groups reconstructs that exact keyboard order.
 * Match ranking inside each group is preserved. The component and the ARIA
 * `aria-activedescendant` builder must agree on the option ids, so both read
 * the order from here instead of grouping again.
 */
export function groupPaletteItems(
  items: ReadonlyArray<PaletteItem>,
): Array<[PaletteGroup, PaletteItem[]]> {
  const groups = new Map<PaletteGroup, PaletteItem[]>();
  for (const item of items) {
    const groupItems = groups.get(item.group) ?? [];
    groupItems.push(item);
    groups.set(item.group, groupItems);
  }
  return Array.from(groups.entries());
}

/** The DOM id of the active option, matching the id `CommandPalette` renders. */
export function paletteOptionId(
  listId: string,
  items: ReadonlyArray<PaletteItem>,
  activeIndex: number,
): string | undefined {
  const active = items[activeIndex];
  if (!active) {
    return undefined;
  }
  for (const [group, groupItems] of groupPaletteItems(items)) {
    const indexInGroup = groupItems.findIndex((item) => item.id === active.id);
    if (indexInGroup >= 0) {
      return `${listId}-option-${group}-${indexInGroup}`;
    }
  }
  return undefined;
}
