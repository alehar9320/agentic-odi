// Responsive ShellBar chrome: the left toggle is mobile-only (desktop uses the
// drawer rail) and the command palette trigger is desktop-only.
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

vi.mock("../../lib/swUpdate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/swUpdate")>();
  return { ...actual, useAppUpdate: vi.fn(() => ({ ready: false, dismissed: false })) };
});

vi.mock("../../updater", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../updater")>();
  return { ...actual, useUpdateSnapshotOptional: vi.fn(() => null) };
});

import { useAppUpdate } from "../../lib/swUpdate";
import { useStudio } from "../../state/StudioContext";
import { useUpdateSnapshotOptional } from "../../updater";
import { ShellBar } from "./ShellBar";

beforeEach(() => {
  vi.mocked(useAppUpdate).mockReturnValue({ ready: false, dismissed: false });
  vi.mocked(useUpdateSnapshotOptional).mockReturnValue(null);
});

describe("ShellBar", () => {
  it("shows only the right drawer toggle while the desktop left drawer is open", () => {
    vi.mocked(useStudio).mockReturnValue({ unreadSignalCount: 0, activePanel: null, openPanel: vi.fn() } as never);
    render(
      <ShellBar
        leftDrawerOpen
        rightDrawerOpen={false}
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: "Show navigation" })).toBeNull();
    const rightToggle = screen.getByRole("button", { name: "Show details panel" });
    expect(rightToggle).toHaveAttribute("aria-expanded", "false");
    expect(rightToggle).not.toHaveAttribute("aria-controls");
  });

  it("wires aria-controls only when the target drawer is present", () => {
    vi.mocked(useStudio).mockReturnValue({ unreadSignalCount: 0, activePanel: null, openPanel: vi.fn() } as never);
    const { rerender } = render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        isMobile
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
      />,
    );

    const leftClosed = screen.getByRole("button", { name: /^Open menu$/ });
    expect(leftClosed).toHaveAttribute("aria-expanded", "false");
    expect(leftClosed).not.toHaveAttribute("aria-controls");

    rerender(
      <ShellBar
        leftDrawerOpen
        rightDrawerOpen
        isMobile
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
      />,
    );

    const leftOpen = screen.getByRole("button", { name: /^Open menu$/ });
    expect(leftOpen).toHaveAttribute("aria-expanded", "true");
    expect(leftOpen).toHaveAttribute("aria-controls", "studio-left-drawer");
    expect(screen.queryByRole("button", { name: "Hide details panel" })).not.toBeInTheDocument();

    rerender(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen
        isMobile={false}
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
      />,
    );

    const rightOpen = screen.getByRole("button", { name: "Hide details panel" });
    expect(rightOpen).toHaveAttribute("aria-expanded", "true");
    expect(rightOpen).toHaveAttribute("aria-controls", "studio-right-drawer");
  });

  it("calls the drawer toggle callbacks on click", () => {
    vi.mocked(useStudio).mockReturnValue({ unreadSignalCount: 2, activePanel: null, openPanel: vi.fn() } as never);
    const onToggleLeftDrawer = vi.fn();
    const onToggleRightDrawer = vi.fn();

    // One toggle per form factor: navigation on mobile, details on desktop.
    const { rerender } = render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        isMobile
        onToggleLeftDrawer={onToggleLeftDrawer}
        onToggleRightDrawer={onToggleRightDrawer}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Open menu/ }));

    rerender(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        isMobile={false}
        onToggleLeftDrawer={onToggleLeftDrawer}
        onToggleRightDrawer={onToggleRightDrawer}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show details panel" }));

    expect(onToggleLeftDrawer).toHaveBeenCalledOnce();
    expect(onToggleRightDrawer).toHaveBeenCalledOnce();
    expect(screen.getByRole("status")).toHaveTextContent("2 new notifications");
  });

  it("renders no update button by default when no update is ready", () => {
    vi.mocked(useStudio).mockReturnValue({ unreadSignalCount: 0, activePanel: null, openPanel: vi.fn() } as never);
    render(
      <ShellBar
        leftDrawerOpen
        rightDrawerOpen={false}
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: /update/i })).toBeNull();
  });

  it("has no Home button: Home lives in the drawer, collapsed or not", () => {
    vi.mocked(useStudio).mockReturnValue({ unreadSignalCount: 0, activePanel: null, openPanel: vi.fn() } as never);

    const { container, rerender } = render(
      <ShellBar leftDrawerOpen={false} rightDrawerOpen={false} onToggleLeftDrawer={vi.fn()} onToggleRightDrawer={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: /go to home/i })).toBeNull();
    expect(screen.queryByRole("button", { name: "Show navigation" })).toBeNull();
    expect(container.querySelector('[data-tour="views-menu"]')).not.toBeNull();

    rerender(
      <ShellBar leftDrawerOpen={false} rightDrawerOpen={false} isMobile onToggleLeftDrawer={vi.fn()} onToggleRightDrawer={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: /^Open menu$/ })).toHaveAttribute("data-tour", "nav-toggle");
    expect(screen.queryByRole("button", { name: /go to home/i })).toBeNull();
  });

  it("renders command palette trigger on desktop when onOpenPalette is provided and calls it on click", () => {
    vi.mocked(useStudio).mockReturnValue({
      unreadSignalCount: 0,
      activePanel: null,
      openPanel: vi.fn(),
      openSearch: vi.fn(),
    } as never);
    const onOpenPalette = vi.fn();
    render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
        onOpenPalette={onOpenPalette}
      />,
    );

    const paletteBtn = screen.getByRole("button", { name: /open command palette/i });
    expect(paletteBtn).toBeInTheDocument();
    expect(paletteBtn).toHaveAttribute("aria-keyshortcuts", "Control+K Meta+K");
    fireEvent.click(paletteBtn);
    expect(onOpenPalette).toHaveBeenCalledOnce();
  });

  it("opens the one search box from the bar control", () => {
    const openSearch = vi.fn();
    vi.mocked(useStudio).mockReturnValue({
      unreadSignalCount: 0,
      activePanel: null,
      openPanel: vi.fn(),
      openSearch,
    } as never);
    render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
      />,
    );

    const button = screen.getByRole("button", { name: "Search everything" });
    expect(button).toHaveAttribute("aria-keyshortcuts", "Control+Shift+F Meta+Shift+F");

    fireEvent.click(button);
    expect(openSearch).toHaveBeenCalledTimes(1);
  });

  it("hides command palette trigger on mobile", () => {
    vi.mocked(useStudio).mockReturnValue({
      unreadSignalCount: 0,
      activePanel: null,
      openPanel: vi.fn(),
      openSearch: vi.fn(),
    } as never);
    render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        isMobile
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
        onOpenPalette={vi.fn()}
      />,
    );

    expect(screen.queryByRole("button", { name: /open command palette/i })).toBeNull();
  });

  it("displays shortcut hints in button titles", () => {
    vi.mocked(useStudio).mockReturnValue({
      unreadSignalCount: 0,
      activePanel: null,
      openPanel: vi.fn(),
      openSearch: vi.fn(),
    } as never);
    const onOpenPalette = vi.fn();
    const { unmount } = render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
        onOpenPalette={onOpenPalette}
      />,
    );

    // Desktop: the left toggle lives in the drawer rail, so the bar only hints
    // the right toggle and the command palette.
    const rightToggle = screen.getByRole("button", { name: "Show details panel" });
    expect(rightToggle.getAttribute("title")).toContain("(");

    const paletteBtn = screen.getByRole("button", { name: /open command palette/i });
    expect(paletteBtn.getAttribute("title")).toContain("(");

    unmount();

    // Mobile: the bar carries the left toggle instead.
    render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        isMobile
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
      />,
    );

    const leftToggle = screen.getByRole("button", { name: /^Open menu$/ });
    expect(leftToggle.getAttribute("title")).toContain("(");
  });
});

describe("ShellBar mobile top bar (#1816)", () => {
  const mobileContext = (overrides: Record<string, unknown> = {}) => ({
    unreadSignalCount: 0,
    activePanel: null,
    openPanel: vi.fn(),
    capabilities: [],
    deviceStatus: { checkedAt: null },
    ...overrides,
  });

  function renderMobile(overrides: Record<string, unknown> = {}, onOpenPalette?: () => void) {
    vi.mocked(useStudio).mockReturnValue(mobileContext(overrides) as never);
    return render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        isMobile
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
        onOpenPalette={onOpenPalette}
      />,
    );
  }

  it("renders a single hamburger control and hides the desktop-only bar controls", () => {
    const { container } = renderMobile({}, vi.fn());

    const menu = screen.getByRole("button", { name: "Open menu" });
    expect(menu).toHaveAttribute("data-tour", "nav-toggle");
    expect(menu).toHaveAttribute("aria-expanded", "false");
    expect(menu.querySelector("svg")).not.toBeNull();
    expect(menu.querySelector(".drawer__menu-dot")).toBeNull();
    expect(screen.queryByRole("button", { name: "Search everything" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open activity centre" })).toBeNull();
    expect(screen.queryByRole("button", { name: "What works here" })).toBeNull();
    expect(screen.queryByRole("button", { name: /update/i })).toBeNull();
    expect(screen.queryByRole("button", { name: /open command palette/i })).toBeNull();
    expect(container.querySelector('[data-tour="views-menu"]')).toBeNull();
  });

  it("names the menu button with unread notifications and shows the attention dot", () => {
    renderMobile({ unreadSignalCount: 2 });

    const menu = screen.getByRole("button", { name: "Open menu, 2 new notifications" });
    expect(menu).toHaveAttribute("aria-label", "Open menu, 2 new notifications");
    expect(menu.querySelector(".drawer__menu-dot")).toHaveAttribute("aria-hidden", "true");
  });

  it("names the menu button when a web update is ready", () => {
    vi.mocked(useAppUpdate).mockReturnValue({ ready: true, dismissed: false });

    renderMobile();

    const menu = screen.getByRole("button", { name: "Open menu, update ready" });
    expect(menu.querySelector(".drawer__menu-dot")).not.toBeNull();
  });

  it("names the menu button when a capability is unavailable", () => {
    renderMobile({
      capabilities: [
        {
          id: "sidecar-mcp",
          label: "Sidecar MCP",
          description: "Runs MCP servers through the sidecar.",
          status: "unavailable",
        },
      ],
    });

    expect(
      screen.getByRole("button", { name: "Open menu, capability unavailable" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^Open menu, capability unavailable$/ })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
  });
});

describe("ShellBar what works here (#509)", () => {
  const stubContext = (overrides: Record<string, unknown> = {}) => ({
    unreadSignalCount: 0,
    activePanel: null,
    openPanel: vi.fn(),
    closeCustomize: vi.fn(),
    openSetup: vi.fn(),
    recheckConnections: vi.fn().mockResolvedValue(undefined),
    capabilities: [],
    deviceStatus: { checkedAt: null },
    ...overrides,
  });

  function renderBar() {
    return render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
      />,
    );
  }

  it("offers one quiet control that names the question, not the answer", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        capabilities: [
          {
            id: "local-data",
            label: "Local canvas data",
            description: "Jobs, steps, and outcomes stored in your browser.",
            status: "available",
          },
          {
            id: "sidecar-mcp",
            label: "Sidecar MCP",
            description: "Runs MCP servers through the sidecar.",
            status: "unavailable",
          },
        ],
        deviceStatus: { checkedAt: "2026-11-11T00:00:00.000Z" },
      }) as never,
    );
    renderBar();

    const control = screen.getByRole("button", { name: "What works here" });
    expect(control).toHaveAttribute("aria-haspopup", "dialog");
    expect(control).toHaveAttribute("aria-expanded", "false");
    // The label does not change with state: the answer lives in the popover.
    expect(control.textContent).toContain("What works here");
  });

  it("opens the capability popover and closes on Escape", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        capabilities: [
          {
            id: "local-data",
            label: "Local canvas data",
            description: "Jobs, steps, and outcomes stored in your browser.",
            status: "available",
          },
        ],
      }) as never,
    );
    renderBar();

    fireEvent.click(screen.getByRole("button", { name: "What works here" }));
    const dialog = screen.getByRole("dialog", { name: "What works here" });
    expect(dialog).toBeInTheDocument();
    expect(screen.getByText("Works here")).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "What works here" })).toBeNull();
  });

  it("starts the local service from the footer when a sidecar probe failed", () => {
    const closeCustomize = vi.fn();
    const openSetup = vi.fn();
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        closeCustomize,
        openSetup,
        capabilities: [
          {
            id: "sidecar-mcp",
            label: "Sidecar MCP",
            description: "Runs MCP servers through the sidecar.",
            status: "unavailable",
          },
        ],
      }) as never,
    );
    renderBar();

    fireEvent.click(screen.getByRole("button", { name: "What works here" }));
    fireEvent.click(screen.getByRole("button", { name: "Start the local service" }));

    expect(closeCustomize).toHaveBeenCalledOnce();
    expect(openSetup).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog", { name: "What works here" })).toBeNull();
  });

  it("rechecks connections from the footer when a sidecar is running", () => {
    const recheckConnections = vi.fn().mockResolvedValue(undefined);
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        recheckConnections,
        capabilities: [
          {
            id: "sidecar-mcp",
            label: "Sidecar MCP",
            description: "Runs MCP servers through the sidecar.",
            status: "available",
          },
        ],
      }) as never,
    );
    renderBar();

    fireEvent.click(screen.getByRole("button", { name: "What works here" }));
    fireEvent.click(screen.getByRole("button", { name: "Recheck" }));

    expect(recheckConnections).toHaveBeenCalledOnce();
  });

  it("opens Settings from the popover footer", () => {
    const openPanel = vi.fn();
    vi.mocked(useStudio).mockReturnValue(stubContext({ openPanel }) as never);
    renderBar();

    fireEvent.click(screen.getByRole("button", { name: "What works here" }));
    fireEvent.click(screen.getByRole("button", { name: "Open Settings" }));

    expect(openPanel).toHaveBeenCalledWith("settings");
    expect(screen.queryByRole("dialog", { name: "What works here" })).toBeNull();
  });
});
