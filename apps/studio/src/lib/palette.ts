/**
 * The data model behind the command palette (#1180).
 *
 * Every searchable entry has one stable id, group, title, enabled state, and
 * destination. Commands come from the slash-command registry; panels that no
 * command already reaches come from the workspace panel registry. Nothing here
 * copies a handler or renders UI — the overlay stays a thin view over this
 * index.
 */

import { SETTINGS_PANEL, WORKSPACE_PANELS } from "../components/workspace/panels";
import type { WorkspacePanelId } from "../types";
import { STUDIO_COMMANDS, type StudioCommand } from "./commands";

/** A command as the palette sees it: the registry entry plus an optional gate. */
export interface PaletteCommand extends StudioCommand {
  enabled?: boolean;
  disabledReason?: string;
}

/** The parts of a workspace panel the palette needs; `PanelDefinition` fits. */
export interface PalettePanel {
  id: WorkspacePanelId;
  label: string;
  blurb: string;
}

/** The two registries the index is built from. */
export interface PaletteSources {
  commands: readonly PaletteCommand[];
  panels: readonly PalettePanel[];
}

export type PaletteDestination =
  | { kind: "command"; commandId: StudioCommand["id"] }
  | { kind: "panel"; panelId: WorkspacePanelId };

export interface PaletteItem {
  /** Stable across rebuilds: one per command or uncovered panel. */
  id: string;
  group: string;
  title: string;
  keywords: string[];
  enabled: boolean;
  disabledReason?: string;
  destination: PaletteDestination;
}

/** Panels no command reaches are grouped here, after every command group. */
export const PANEL_GROUP = "Go to";

/** The order groups appear in when two items rank equally. */
export const PALETTE_GROUP_ORDER: readonly string[] = [
  "Start",
  "Explore",
  "Act",
  "Studio",
  PANEL_GROUP,
];

export const DEFAULT_PALETTE_SOURCES: PaletteSources = {
  commands: STUDIO_COMMANDS,
  panels: [...WORKSPACE_PANELS, SETTINGS_PANEL],
};

interface IndexedItem {
  item: PaletteItem;
  /** Everything the query is matched against, lowercased once. */
  haystack: string;
  /** Position in the source registries, for stable ties. */
  order: number;
}

function commandItem(command: PaletteCommand, order: number): IndexedItem {
  const item: PaletteItem = {
    id: `command:${command.id}`,
    group: command.category,
    title: command.label,
    keywords: [...(command.keywords ?? [])],
    enabled: command.enabled !== false,
    destination: { kind: "command", commandId: command.id },
  };
  if (command.enabled === false) {
    item.disabledReason = command.disabledReason ?? "Not available right now";
  }
  const haystack = [command.name.slice(1), command.label, command.description, ...item.keywords]
    .join(" ")
    .toLowerCase();
  return { item, haystack, order };
}

function panelItem(panel: PalettePanel, order: number): IndexedItem {
  const item: PaletteItem = {
    id: `panel:${panel.id}`,
    group: PANEL_GROUP,
    title: panel.label,
    keywords: [],
    enabled: true,
    destination: { kind: "panel", panelId: panel.id },
  };
  const haystack = [panel.label, panel.blurb].join(" ").toLowerCase();
  return { item, haystack, order };
}

/**
 * Build the index once. A duplicate id keeps its first occurrence, so a source
 * that lists the same destination twice cannot show it twice.
 */
function buildIndex(sources: PaletteSources): IndexedItem[] {
  const seen = new Set<string>();
  const index: IndexedItem[] = [];

  const add = (entry: IndexedItem) => {
    if (seen.has(entry.item.id)) {
      return;
    }
    seen.add(entry.item.id);
    index.push(entry);
  };

  sources.commands.forEach((command, order) => add(commandItem(command, order)));

  const reached = new Set<WorkspacePanelId>(
    sources.commands
      .map((command) => command.id)
      .filter((id): id is WorkspacePanelId => sources.panels.some((panel) => panel.id === id)),
  );
  sources.panels
    .filter((panel) => !reached.has(panel.id))
    .forEach((panel, order) => add(panelItem(panel, sources.commands.length + order)));

  return index;
}

/** `-1` when the query does not match; lower is a better match. */
function rank(query: string, entry: IndexedItem): number {
  const title = entry.item.title.toLowerCase();
  if (title === query) {
    return 0;
  }
  if (title.startsWith(query)) {
    return 1;
  }
  return entry.haystack.includes(query) ? 2 : -1;
}

function groupOrder(group: string): number {
  const position = PALETTE_GROUP_ORDER.indexOf(group);
  return position === -1 ? PALETTE_GROUP_ORDER.length : position;
}

/**
 * The items a query matches, best first.
 *
 * Exact titles rank before prefix matches, which rank before any other
 * substring hit; equal ranks fall back to group order and then to the order the
 * registries declare. An empty query returns nothing — the palette opens on a
 * person's intent, not on an undifferentiated list.
 */
export function buildPaletteItems(
  query: string,
  sources: PaletteSources = DEFAULT_PALETTE_SOURCES,
): PaletteItem[] {
  const needle = query.trim().replace(/^\//, "").toLowerCase();
  if (!needle) {
    return [];
  }

  return buildIndex(sources)
    .map((entry) => ({ entry, score: rank(needle, entry) }))
    .filter((hit) => hit.score >= 0)
    .sort(
      (a, b) =>
        a.score - b.score ||
        groupOrder(a.entry.item.group) - groupOrder(b.entry.item.group) ||
        a.entry.order - b.entry.order,
    )
    .map((hit) => hit.entry.item);
}
