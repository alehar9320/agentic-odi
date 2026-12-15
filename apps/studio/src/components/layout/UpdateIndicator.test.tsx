import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const studio = vi.hoisted(() => ({
  openPanel: vi.fn(),
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => studio,
}));

const swUpdate = vi.hoisted(() => ({
  ready: false,
  dismissed: false,
  reloadForUpdate: vi.fn(),
}));

vi.mock("../../lib/swUpdate", () => ({
  useAppUpdate: () => ({ ready: swUpdate.ready, dismissed: swUpdate.dismissed }),
  reloadForUpdate: swUpdate.reloadForUpdate,
}));

const desktop = vi.hoisted(() => ({
  snapshot: null as Record<string, unknown> | null,
  installAndRestart: vi.fn(),
  retry: vi.fn(),
}));

vi.mock("../../updater", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../updater")>();
  return {
    ...actual,
    useUpdateSnapshotOptional: () => desktop.snapshot,
    useUpdateServiceOptional: () =>
      desktop.snapshot
        ? { installAndRestart: desktop.installAndRestart, retry: desktop.retry }
        : null,
  };
});

import { initialSnapshot, reduce } from "../../updater/machine";
import { UpdateIndicator, selectUpdateIndicator } from "./UpdateIndicator";

const NOW = 1_700_000_000_000;

describe("selectUpdateIndicator", () => {
  it("returns null when neither web nor desktop has an update", () => {
    expect(selectUpdateIndicator(null, false)).toBeNull();
    expect(selectUpdateIndicator(initialSnapshot(), false)).toBeNull();
    expect(
      selectUpdateIndicator(
        reduce(initialSnapshot(), {
          type: "check-found",
          currentVersion: "0.11.0",
          update: { version: "0.12.0", date: "", notes: "" },
          at: NOW,
        }),
        false,
      ),
    ).toBeNull();
  });

  it("returns web ready even when the corner toast was dismissed", () => {
    expect(selectUpdateIndicator(null, true)).toEqual({ source: "web", kind: "ready" });
  });

  it("returns desktop ready even when dismissedVersion matches", () => {
    let snap = reduce(initialSnapshot(), {
      type: "check-found",
      currentVersion: "0.11.0",
      update: { version: "0.12.0", date: "", notes: "" },
      at: NOW,
    });
    snap = reduce(snap, { type: "installed" });
    snap = reduce(snap, { type: "dismissed" });

    expect(selectUpdateIndicator(snap, false)).toEqual({
      source: "desktop",
      kind: "ready",
      version: "0.12.0",
      pendingInstall: false,
    });
  });

  it("returns null when desktop version was skipped", () => {
    let snap = reduce(initialSnapshot(), {
      type: "check-found",
      currentVersion: "0.11.0",
      update: { version: "0.12.0", date: "", notes: "" },
      at: NOW,
    });
    snap = reduce(snap, { type: "skipped", version: "0.12.0" });

    expect(selectUpdateIndicator(snap, false)).toBeNull();
  });
});

describe("UpdateIndicator", () => {
  beforeEach(() => {
    swUpdate.ready = false;
    swUpdate.dismissed = false;
    swUpdate.reloadForUpdate.mockClear();
    desktop.snapshot = null;
    desktop.installAndRestart.mockClear();
    desktop.retry.mockClear();
    studio.openPanel.mockClear();
  });

  it("renders nothing when no update is ready", () => {
    const { container } = render(<UpdateIndicator />);
    expect(container.firstChild).toBeNull();
  });

  it("renders a bell button for web updates and refreshes on click", () => {
    swUpdate.ready = true;
    swUpdate.dismissed = true;
    render(<UpdateIndicator />);

    const trigger = screen.getByRole("button", { name: "Update available" });
    fireEvent.click(trigger);

    const refreshItem = screen.getByRole("menuitem", { name: "Refresh now" });
    fireEvent.click(refreshItem);
    expect(swUpdate.reloadForUpdate).toHaveBeenCalledTimes(1);
  });

  it("renders desktop ready menu with Restart now and Update settings", () => {
    desktop.snapshot = {
      phase: "ready",
      available: { version: "1.2.0" },
      pendingInstall: false,
      skippedVersion: null,
      dismissedVersion: null,
      error: null,
    };
    render(<UpdateIndicator />);

    fireEvent.click(screen.getByRole("button", { name: "Update available (Version 1.2.0)" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Restart now" }));
    expect(desktop.installAndRestart).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "Update available (Version 1.2.0)" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Update settings" }));
    expect(studio.openPanel).toHaveBeenCalledWith("settings");
  });

  it("uses Update & restart when pendingInstall is true", () => {
    desktop.snapshot = {
      phase: "ready",
      available: { version: "1.2.0" },
      pendingInstall: true,
      skippedVersion: null,
      dismissedVersion: null,
      error: null,
    };
    render(<UpdateIndicator />);

    fireEvent.click(screen.getByRole("button", { name: "Update available (Version 1.2.0)" }));
    expect(screen.getByText("Updating closes and reopens Studio.")).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Update & restart" })).toBeInTheDocument();
  });

  it("renders desktop error menu with Try again", () => {
    desktop.snapshot = {
      phase: "error",
      available: { version: "1.2.0" },
      pendingInstall: false,
      skippedVersion: null,
      dismissedVersion: null,
      error: "Permission denied",
    };
    render(<UpdateIndicator />);

    fireEvent.click(screen.getByRole("button", { name: "Update needs attention" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Try again" }));
    expect(desktop.retry).toHaveBeenCalledTimes(1);
  });
});
