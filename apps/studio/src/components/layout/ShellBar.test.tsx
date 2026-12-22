import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { useStudio } from "../../state/StudioContext";
import { ShellBar } from "./ShellBar";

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
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
      />,
    );

    const leftClosed = screen.getByRole("button", { name: "Show navigation" });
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

    const leftOpen = screen.getByRole("button", { name: "Show navigation" });
    expect(leftOpen).toHaveAttribute("aria-expanded", "true");
    expect(leftOpen).toHaveAttribute("aria-controls", "studio-left-drawer");

    const rightOpen = screen.getByRole("button", { name: "Hide details panel" });
    expect(rightOpen).toHaveAttribute("aria-expanded", "true");
    expect(rightOpen).toHaveAttribute("aria-controls", "studio-right-drawer");
  });

  it("calls the drawer toggle callbacks on click", () => {
    vi.mocked(useStudio).mockReturnValue({ unreadSignalCount: 2, activePanel: null, openPanel: vi.fn() } as never);
    const onToggleLeftDrawer = vi.fn();
    const onToggleRightDrawer = vi.fn();

    render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        onToggleLeftDrawer={onToggleLeftDrawer}
        onToggleRightDrawer={onToggleRightDrawer}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Show navigation" }));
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

  it("exposes data-tour targets and the collapsible home button when left drawer is collapsed", () => {
    vi.mocked(useStudio).mockReturnValue({ unreadSignalCount: 0, activePanel: null, openPanel: vi.fn() } as never);
    const onHome = vi.fn();

    const { container } = render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        onHome={onHome}
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
      />,
    );

    expect(screen.getByRole("button", { name: "Show navigation" })).toHaveAttribute("data-tour", "nav-toggle");
    expect(container.querySelector('[data-tour="views-menu"]')).not.toBeNull();
    const brand = screen.getByRole("button", { name: /go to home/i });
    expect(brand.getAttribute("aria-label")).toBe("Living Studio, go to home");
    expect(container.querySelector('.brand__mark svg[data-filled="true"]')).not.toBeNull();
    fireEvent.click(brand);
    expect(onHome).toHaveBeenCalledOnce();
  });

  it("renders the outline HomeIcon when the session is not on home", () => {
    vi.mocked(useStudio).mockReturnValue({
      unreadSignalCount: 0,
      activePanel: null,
      openPanel: vi.fn(),
      messages: [{ id: "m-1", role: "user", content: "hi" }],
    } as never);
    const onHome = vi.fn();

    const { container } = render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        onHome={onHome}
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
      />,
    );

    const brand = screen.getByRole("button", { name: /go to home/i });
    expect(container.querySelector('.brand__mark svg[data-filled="false"]')).not.toBeNull();
    expect(brand.getAttribute("aria-current")).toBeNull();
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
