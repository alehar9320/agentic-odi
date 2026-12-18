import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BannerBridge, useBannerActionDispatcher } from "./BannerBridge";
import { BannerProvider, useBanner } from "./BannerProvider";
import { BannerStack } from "./BannerStack";

const studio = vi.hoisted(() => ({
  llmHealth: { healthy: true as boolean | null, message: "" },
  streaming: false,
  storageFull: false,
  dismissSidecarNotice: vi.fn(),
  dismissToast: vi.fn(),
  recheckConnections: vi.fn(),
  openSetup: vi.fn(),
  openPanel: vi.fn(),
  exportWorkspace: vi.fn(),
  ask: vi.fn(),
}));

const originalOnLine = Object.getOwnPropertyDescriptor(window.navigator, "onLine");

/** jsdom reports `onLine: true`; the offline path needs to flip it and dispatch
 * the event the bridge subscribes to. */
function setOnLine(value: boolean) {
  Object.defineProperty(window.navigator, "onLine", { value, configurable: true });
}

function goOffline() {
  setOnLine(false);
  act(() => {
    window.dispatchEvent(new Event("offline"));
  });
}

function goOnline() {
  setOnLine(true);
  act(() => {
    window.dispatchEvent(new Event("online"));
  });
}

vi.mock("../state/StudioContext", () => ({
  useStudio: () => studio,
}));

/** The update handshake is mocked so a test can stage a build without a worker. */
const swUpdate = vi.hoisted(() => ({
  ready: false,
  dismissed: false,
  dismissAppUpdate: vi.fn(),
  reloadForUpdate: vi.fn(),
}));

vi.mock("../lib/swUpdate", () => ({
  useAppUpdate: () => ({ ready: swUpdate.ready, dismissed: swUpdate.dismissed }),
  dismissAppUpdate: swUpdate.dismissAppUpdate,
  reloadForUpdate: swUpdate.reloadForUpdate,
}));

const desktopUpdater = vi.hoisted(() => ({
  snapshot: null as Record<string, unknown> | null,
  installAndRestart: vi.fn(),
  dismiss: vi.fn(),
}));

vi.mock("../updater", () => ({
  useUpdateSnapshotOptional: () => desktopUpdater.snapshot,
  useUpdateServiceOptional: () =>
    desktopUpdater.snapshot
      ? { installAndRestart: desktopUpdater.installAndRestart, dismiss: desktopUpdater.dismiss }
      : null,
}));

/** The real shell wiring: bridge in, dispatcher out. */
function Shell() {
  const { view } = useBanner();
  const { onIntent, onAction, onDismiss } = useBannerActionDispatcher();
  return (
    <BannerStack
      banners={view.visible}
      overflow={view.overflow}
      onDismiss={onDismiss}
      onAction={onAction}
      onIntent={onIntent}
    />
  );
}

function renderShell() {
  return render(
    <BannerProvider>
      <BannerBridge />
      <Shell />
    </BannerProvider>,
  );
}

describe("BannerBridge", () => {
  beforeEach(() => {
    studio.llmHealth = { healthy: true, message: "" };
    studio.streaming = false;
    studio.storageFull = false;
    swUpdate.ready = false;
    swUpdate.dismissed = false;
    desktopUpdater.snapshot = null;
    setOnLine(true);
  });

  afterEach(() => {
    setOnLine(true);
    if (originalOnLine) {
      Object.defineProperty(window.navigator, "onLine", originalOnLine);
    }
  });

  it("raises nothing while the model is healthy", () => {
    studio.llmHealth = { healthy: true, message: "" };
    renderShell();
    expect(screen.queryByText(/Working by hand/i)).not.toBeInTheDocument();
  });

  it("raises nothing when no model is chosen, because that studio is working", () => {
    // The supported state a first-time hosted visitor is actually in: local
    // data, local memory, no model. It used to meet a "Working by hand" strip
    // telling them the assistant was paused. A supported state needs no notice;
    // the bar names the mode it is in.
    studio.llmHealth = { healthy: false, message: "no model" };
    renderShell();

    expect(screen.queryByText(/Working by hand/i)).not.toBeInTheDocument();
    expect(document.querySelector(".banner")).toBeNull();
  });

  it("raises the storage-full strip with Export as its one action", () => {
    studio.storageFull = true;
    renderShell();

    expect(screen.getByText(/out of space for this site/i)).toBeInTheDocument();
    expect(screen.getByText(/existing work is safe/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export" })).toBeInTheDocument();
  });

  it("exports the workspace from the strip, and never clears anything", () => {
    studio.storageFull = true;
    studio.exportWorkspace.mockClear();
    renderShell();

    act(() => {
      screen.getByRole("button", { name: "Export" }).click();
    });

    expect(studio.exportWorkspace).toHaveBeenCalledTimes(1);
  });

  it("clears the storage-full strip once the pause lifts", () => {
    studio.storageFull = true;
    const { rerender } = renderShell();
    expect(screen.getByText(/out of space for this site/i)).toBeInTheDocument();

    studio.storageFull = false;
    rerender(
      <BannerProvider>
        <BannerBridge />
        <Shell />
      </BannerProvider>,
    );
    expect(screen.queryByText(/out of space for this site/i)).not.toBeInTheDocument();
  });

  it("says one line naming what still works when the browser goes offline", () => {
    renderShell();
    expect(screen.queryByText(/you're offline/i)).not.toBeInTheDocument();

    goOffline();

    expect(screen.getByText(/you're offline/i)).toBeInTheDocument();
    expect(screen.getByText(/on this device/i)).toBeInTheDocument();
  });

  it("does not repeat the offline line when the connection flaps", () => {
    renderShell();
    goOffline();
    goOnline();
    goOffline();

    expect(screen.getAllByText(/you're offline/i)).toHaveLength(1);
  });

  it("clears the offline line when the connection comes back", () => {
    renderShell();
    goOffline();
    expect(screen.getByText(/you're offline/i)).toBeInTheDocument();

    goOnline();

    expect(screen.queryByText(/you're offline/i)).not.toBeInTheDocument();
  });

  it("says offline rather than working-by-hand while the browser has no network", () => {
    // One condition, one line: the offline strip already names what still works,
    // so the model strip would only repeat it.
    studio.llmHealth = { healthy: false, message: "no model" };
    renderShell();
    goOffline();

    expect(screen.getByText(/you're offline/i)).toBeInTheDocument();
    expect(screen.queryByText(/Working by hand/i)).not.toBeInTheDocument();
  });

  it("still says nothing about the model once the browser is back online", () => {
    studio.llmHealth = { healthy: false, message: "no model" };
    renderShell();
    goOffline();
    goOnline();

    expect(screen.queryByText(/Working by hand/i)).not.toBeInTheDocument();
    expect(document.querySelector(".banner")).toBeNull();
  });

  it("offers a reload once, never a forced one, when a new build is staged", () => {
    swUpdate.ready = true;
    renderShell();

    expect(screen.getByText(/update ready/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Refresh" })).toBeInTheDocument();
    const cornerDock = document.querySelector(".banner-dock--corner");
    expect(cornerDock?.textContent).toMatch(/update ready/i);
  });

  it("waits until a streamed turn ends before offering the reload", () => {
    // Reloading under a streaming reply would drop it, so the offer waits.
    studio.streaming = true;
    swUpdate.ready = true;
    const { rerender } = renderShell();
    expect(screen.queryByText(/update ready/i)).not.toBeInTheDocument();

    studio.streaming = false;
    rerender(
      <BannerProvider>
        <BannerBridge />
        <Shell />
      </BannerProvider>,
    );
    expect(screen.getByText(/update ready/i)).toBeInTheDocument();
  });

  it("reloads only when the person asks", () => {
    swUpdate.ready = true;
    swUpdate.reloadForUpdate.mockClear();
    renderShell();

    expect(swUpdate.reloadForUpdate).not.toHaveBeenCalled();

    act(() => {
      screen.getByRole("button", { name: "Refresh" }).click();
    });

    expect(swUpdate.reloadForUpdate).toHaveBeenCalledTimes(1);
  });

  it("keeps the reload offer dismissed once the person hides it", () => {
    swUpdate.ready = true;
    swUpdate.dismissAppUpdate.mockClear();
    renderShell();

    act(() => {
      screen.getByRole("button", { name: "Dismiss" }).click();
    });

    expect(swUpdate.dismissAppUpdate).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/update ready/i)).not.toBeInTheDocument();
  });

  it("keeps desktop background downloads silent and offers a corner toast once ready", () => {
    desktopUpdater.snapshot = {
      phase: "downloading",
      available: { version: "1.2.0" },
      progress: { received: 50, total: 100 },
      pendingInstall: false,
      skippedVersion: null,
      dismissedVersion: null,
    };
    const { rerender } = renderShell();
    expect(screen.queryByText(/1\.2\.0 ready/i)).not.toBeInTheDocument();

    desktopUpdater.snapshot = {
      ...desktopUpdater.snapshot,
      phase: "ready",
      progress: null,
      installed: true,
    };
    rerender(
      <BannerProvider>
        <BannerBridge />
        <Shell />
      </BannerProvider>,
    );
    expect(screen.getByText(/version 1\.2\.0 ready/i)).toBeInTheDocument();

    desktopUpdater.installAndRestart.mockClear();
    act(() => {
      screen.getByRole("button", { name: "Restart" }).click();
    });
    expect(desktopUpdater.installAndRestart).toHaveBeenCalledTimes(1);
  });

  it("dismissing the desktop corner toast calls updateService.dismiss()", () => {
    desktopUpdater.snapshot = {
      phase: "ready",
      available: { version: "1.2.0" },
      progress: null,
      installed: true,
      pendingInstall: true,
      skippedVersion: null,
      dismissedVersion: null,
    };
    desktopUpdater.dismiss.mockClear();
    renderShell();

    expect(screen.getByRole("button", { name: "Update & restart" })).toBeInTheDocument();
    act(() => {
      screen.getByRole("button", { name: "Dismiss" }).click();
    });
    expect(desktopUpdater.dismiss).toHaveBeenCalledTimes(1);
  });

  it("clears the backing toast when an error banner is dismissed", () => {
    // A raised error is a toast the bridge mirrors. Dismissing the banner must
    // clear the toast too, or the next render raises it again.
    studio.dismissToast.mockClear();
    const { result } = renderHook(() => useBannerActionDispatcher(), {
      wrapper: BannerProvider,
    });

    act(() => {
      result.current.onDismiss("toast-7");
    });

    expect(studio.dismissToast).toHaveBeenCalledWith(7);
  });

  it("does not touch the toast list when a non-toast banner is dismissed", () => {
    studio.dismissToast.mockClear();
    const { result } = renderHook(() => useBannerActionDispatcher(), {
      wrapper: BannerProvider,
    });

    act(() => {
      result.current.onDismiss("app-update-ready");
    });

    expect(studio.dismissToast).not.toHaveBeenCalled();
  });
});
