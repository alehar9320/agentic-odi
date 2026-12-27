import type { CanvasData } from "../types";

const REASON_TEXT: Record<string, string> = {
  mcp_unreachable: "the MCP server could not be reached",
  mcp_unreadable: "the MCP server returned nothing usable",
  demo: "demonstration data",
};

export interface CanvasStatus {
  label: "DEMO" | "OFFLINE";
  detail: string;
}

/**
 * True when the canvas is the seed prototype rather than the user's own work.
 * Falls back to `source` so a canvas cached by an older build is still labelled.
 */
export function isSimulatedCanvas(data: CanvasData | null | undefined): boolean {
  if (!data) {
    return false;
  }
  return data.provenance ? data.provenance.kind === "seed" : data.source === "seed";
}

/** The chip the rail shows, or `null` when the canvas is genuinely the user's. */
export function canvasStatus(data: CanvasData | null | undefined): CanvasStatus | null {
  if (!isSimulatedCanvas(data)) {
    return null;
  }
  const reason = data?.provenance?.reason ?? "demo";
  const detail = REASON_TEXT[reason] ?? reason.replaceAll("_", " ");
  const label = reason.startsWith("mcp_") ? "OFFLINE" : "DEMO";
  return { label, detail: `sample data — ${detail}` };
}

/** Whether a canvas holds anything worth drawing, so a board is not drawn over nothing. */
export function canvasHasRecords(data: CanvasData | null | undefined): boolean {
  if (!data) {
    return false;
  }
  return data.jobs.length > 0 || data.steps.length > 0 || data.outcomes.length > 0;
}

/**
 * The one caption for a board whose newest write was kept by the browser store
 * because the sidecar was unreachable. `null` when the server holds everything,
 * so a sidecar write never shows it. Reuses the saved-copy vocabulary rather
 * than adding a second badge.
 */
export function keptByBrowserCaption(
  data: CanvasData | null | undefined,
  sidecarKnown?: boolean | null,
): string | null {
  if (sidecarKnown === false) {
    return null;
  }
  const conflicts = data?.provenance?.sync_conflicts ?? 0;
  if (conflicts > 0) {
    return conflicts === 1
      ? "1 write conflicted with the sidecar · kept in this browser"
      : `${conflicts} writes conflicted with the sidecar · kept in this browser`;
  }
  return data?.provenance?.kept_by_browser ? "Kept by this browser · will sync" : null;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** When the saved copy was produced, from the one timestamp the cache carries. */
export function savedAtTime(data: CanvasData | null | undefined): number | null {
  const iso = data?.provenance?.generated_at;
  if (!iso) {
    return null;
  }
  const parsed = Date.parse(iso);
  return Number.isNaN(parsed) ? null : parsed;
}

/**
 * The caption for a board drawn from the saved copy. It names when the copy was
 * saved when the cache carries a timestamp, and claims no time it does not have.
 * `now` is injectable so the wording is testable without a clock.
 */
export function savedCopyCaption(
  data: CanvasData | null | undefined,
  now: number = Date.now(),
): string {
  const at = savedAtTime(data);
  if (at === null) {
    return "Saved copy on this device";
  }
  const elapsed = Math.max(0, now - at);
  if (elapsed < MINUTE) {
    return "Saved just now";
  }
  if (elapsed < HOUR) {
    const minutes = Math.floor(elapsed / MINUTE);
    return `Saved ${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  }
  if (elapsed < DAY) {
    const hours = Math.floor(elapsed / HOUR);
    return `Saved ${hours} hour${hours === 1 ? "" : "s"} ago`;
  }
  const days = Math.floor(elapsed / DAY);
  return `Saved ${days} day${days === 1 ? "" : "s"} ago`;
}

/**
 * True when this board is the browser's own store and nobody else is keeping a
 * copy. `source` is the storage signal, but `local` is not it: the sidecar
 * answers `local` for its own SQLite repository, so a desktop board would claim
 * the browser had kept it. The browser BFF says `browser`, and a board cached by
 * an older build says neither — the clause stays off rather than lying.
 */
export function isBrowserCanvas(data: CanvasData | null | undefined): boolean {
  return data?.source === "browser";
}

/** The one clause that names the store, so no receipt invents its own. */
export const LOCAL_BOARD_NOTE = "Saved in this browser.";
