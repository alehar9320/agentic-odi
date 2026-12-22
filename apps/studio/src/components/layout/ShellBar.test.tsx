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
    render(
      <ShellBar
        leftDrawerOpen={false}
        rightDrawerOpen={false}
        onToggleLeftDrawer={vi.fn()}
        onToggleRightDrawer={vi.fn()}
        onOpenPalette={onOpenPalette}
      />,
    );

    const leftToggle = screen.getByRole("button", { name: "Show navigation" });
    expect(leftToggle.getAttribute("title")).toContain("(");

    const rightToggle = screen.getByRole("button", { name: "Show details panel" });
    expect(rightToggle.getAttribute("title")).toContain("(");

    const paletteBtn = screen.getByRole("button", { name: /open command palette/i });
    expect(paletteBtn.getAttribute("title")).toContain("(");
  });
});
