import type { WorkspacePanelId } from "../types";

/**
 * Defensive persistence for the command palette recents. A malformed record
 * behaves exactly like a first run, never like a crash.
 */

export const PALETTE_RECENTS_KEY = "studio.palette.recents";
export const MAX_RECENTS = 8;

export type PaletteRecentsStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const VALID_DESTINATIONS = new Set<WorkspacePanelId>([
  "records",
  "landscape",
  "brief",
  "jobmap",
  "segments",
  "evidence",
  "capture",
  "memory",
  "catchup",
  "schedule",
  "dashboard",
  "settings",
]);

function browserStorage(): PaletteRecentsStorage | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function isWorkspacePanelId(value: unknown): value is WorkspacePanelId {
  return typeof value === "string" && VALID_DESTINATIONS.has(value as WorkspacePanelId);
}

function parseRecents(raw: string): WorkspacePanelId[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) {
    return [];
  }
  // Filter to valid panel ids, preserve order, deduplicate keeping first occurrence
  const seen = new Set<WorkspacePanelId>();
  const valid: WorkspacePanelId[] = [];
  for (const item of parsed) {
    if (isWorkspacePanelId(item) && !seen.has(item)) {
      seen.add(item);
      valid.push(item);
    }
  }
  return valid.slice(0, MAX_RECENTS);
}

export function readPaletteRecents(
  storage: PaletteRecentsStorage | null = browserStorage(),
): WorkspacePanelId[] {
  if (!storage) {
    return [];
  }
  try {
    const raw = storage.getItem(PALETTE_RECENTS_KEY);
    return raw ? parseRecents(raw) : [];
  } catch {
    return [];
  }
}

export function writePaletteRecents(
  recents: WorkspacePanelId[],
  storage: PaletteRecentsStorage | null = browserStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.setItem(PALETTE_RECENTS_KEY, JSON.stringify(recents));
  } catch {
    // Storage full or denied: recents still work for this session.
  }
}

export function addPaletteRecent(
  panelId: WorkspacePanelId,
  storage: PaletteRecentsStorage | null = browserStorage(),
): void {
  const current = readPaletteRecents(storage);
  // Remove if already present, then prepend
  const filtered = current.filter((id) => id !== panelId);
  const next = [panelId, ...filtered].slice(0, MAX_RECENTS);
  writePaletteRecents(next, storage);
}

export function clearPaletteRecents(
  storage: PaletteRecentsStorage | null = browserStorage(),
): void {
  if (!storage) {
    return;
  }
  try {
    storage.removeItem(PALETTE_RECENTS_KEY);
  } catch {
    // Nothing to do.
  }
}