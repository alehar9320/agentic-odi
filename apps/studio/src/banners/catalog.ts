/**
 * The closed catalog of banner kinds.
 *
 * One entry per kind, and a new banner is an entry here plus a `raise()` call —
 * never a new component and never a new CSS class. This file is the single
 * source of truth for a banner's severity, life, dock, and default copy.
 */

import type { Banner, BannerDefaults, BannerKind, BannerSeverity, BannerSpec } from "./types";

/** How long a transient banner lingers before it expires. */
export const DEFAULT_DURATION_MS = 6000;

export const BANNER_CATALOG: Record<BannerKind, BannerDefaults> = {
  "sidecar-down": {
    severity: "critical",
    life: "persistent",
    dock: "top",
    title: "The studio sidecar isn't running.",
    body: "The assistant answers from this browser and everything you capture is kept in this browser's local store — for this session only if browser storage is unavailable. Live MCP data waits for the sidecar.",
    dismissible: true,
    actions: [
      { label: "Recheck", action: "recheck-sidecar", tone: "ghost" },
      { label: "Start the sidecar", action: "open-setup", tone: "ghost" },
    ],
  },
  "model-offline": {
    severity: "warning",
    life: "persistent",
    dock: "top",
    title: "Working by hand.",
    body: "No model is reachable, so the assistant is paused. Every change still writes to your ODI repository.",
    dismissible: false,
    actions: [
      { label: "Capture an outcome", action: "open-capture", tone: "ghost" },
      { label: "Map the job", action: "open-jobmap", tone: "ghost" },
      { label: "Set your context", action: "open-setup", tone: "ghost" },
    ],
  },
  "offline": {
    severity: "info",
    life: "persistent",
    dock: "top",
    title: "You're offline.",
    body: "The Studio still opens, and your canvas, conversations, and settings are on this device. Answers come from what is stored here until a connection is back.",
    dismissible: true,
  },
  "app-update-ready": {
    severity: "info",
    life: "transient",
    dock: "corner",
    durationMs: 8_000,
    title: "Update ready",
    body: "Refresh when you're ready.",
    dismissible: true,
    actions: [{ label: "Refresh", action: "reload-app", tone: "primary" }],
  },
  "update-available": {
    severity: "info",
    life: "transient",
    dock: "corner",
    durationMs: 8_000,
    title: "Update available",
    body: "A newer version of Studio is available.",
    dismissible: true,
    actions: [{ label: "Install", action: "install-update", tone: "primary" }],
  },
  "update-ready": {
    severity: "info",
    life: "transient",
    dock: "corner",
    durationMs: 8_000,
    title: "Update ready",
    body: "Restart to apply, or it will update next time you open Studio.",
    dismissible: true,
    actions: [{ label: "Restart", action: "restart", tone: "primary" }],
  },
  "write-rejected": {
    severity: "critical",
    life: "persistent",
    dock: "top",
    title: "That write was rejected.",
    body: "The change was not saved. Nothing was written to your ODI repository.",
    dismissible: true,
  },
  "storage-full": {
    severity: "critical",
    life: "persistent",
    dock: "top",
    title: "This browser is out of space for this site.",
    body: "Your existing work is safe — export it, or free space and try again.",
    dismissible: true,
    actions: [{ label: "Export", action: "export-workspace", tone: "primary" }],
  },
  "model-key-unsaved": {
    severity: "warning",
    life: "persistent",
    dock: "top",
    title: "Your saved API key could not be moved to the sidecar.",
    body: "The key is still on this device and nothing was lost. Retry once the sidecar is running.",
    dismissible: true,
  },
  info: {
    severity: "info",
    life: "transient",
    dock: "corner",
    title: "",
    body: "",
    durationMs: DEFAULT_DURATION_MS,
    dismissible: true,
  },
  success: {
    severity: "success",
    life: "transient",
    dock: "corner",
    title: "",
    body: "",
    durationMs: DEFAULT_DURATION_MS,
    dismissible: true,
  },
  error: {
    severity: "critical",
    life: "transient",
    dock: "corner",
    title: "",
    body: "",
    durationMs: DEFAULT_DURATION_MS,
    dismissible: true,
  },
};

const SEVERITY_WEIGHT: Record<BannerSeverity, number> = {
  critical: 4,
  warning: 3,
  info: 2,
  success: 1,
};

export function severityWeight(severity: BannerSeverity): number {
  return SEVERITY_WEIGHT[severity];
}

/** Merge a spec over its kind's defaults, with the caller winning. */
export function resolveSpec(spec: BannerSpec): Omit<Banner, "id" | "raisedAt"> {
  const defaults = BANNER_CATALOG[spec.kind];
  const life = spec.life ?? defaults.life;
  return {
    kind: spec.kind,
    title: spec.title ?? defaults.title,
    body: spec.body ?? defaults.body,
    severity: spec.severity ?? defaults.severity,
    life,
    dock: defaults.dock,
    durationMs: life === "transient" ? spec.durationMs ?? defaults.durationMs ?? DEFAULT_DURATION_MS : 0,
    actions: spec.actions ?? defaults.actions ?? [],
    dismissible: spec.dismissible ?? defaults.dismissible,
  };
}
