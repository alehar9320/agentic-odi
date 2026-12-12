import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { MobileTabBar } from "./MobileTabBar";

const mockUseStudio = vi.fn();

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => mockUseStudio(),
}));

function renderTabBar(
  overrides: { activePanel?: string | null; unreadSignalCount?: number } = {},
  props: Partial<React.ComponentProps<typeof MobileTabBar>> = {},
) {
  mockUseStudio.mockReturnValue({
    activePanel: null,
    unreadSignalCount: 0,
    ...overrides,
  });

  return render(
    <MobileTabBar
      onSelectChat={vi.fn()}
      onSelectPanel={vi.fn()}
      onOpenViews={vi.fn()}
      {...props}
    />,
  );
}

describe("MobileTabBar", () => {
  it("marks Chat as current when no panel or views sheet is open", () => {
    renderTabBar({ activePanel: null });
    expect(screen.getByRole("button", { name: "Chat" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Focus" })).not.toHaveAttribute("aria-current");
  });

  it("marks Focus, Job Map, or Brief as current when that panel is active", () => {
    renderTabBar({ activePanel: "landscape" });
    expect(screen.getByRole("button", { name: "Focus" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("button", { name: "Chat" })).not.toHaveAttribute("aria-current");
  });

  it("marks Views as current when a secondary panel is active or viewsOpen is true", () => {
    renderTabBar({ activePanel: "dashboard" });
    expect(screen.getByRole("button", { name: "Views" })).toHaveAttribute("aria-current", "page");
  });

  it("announces unread signals on Views", () => {
    renderTabBar({ unreadSignalCount: 3 });
    expect(screen.getByRole("button", { name: "Views, 3 unread" })).toBeInTheDocument();
  });

  it("invokes callbacks when tabs are tapped", () => {
    const onSelectChat = vi.fn();
    const onSelectPanel = vi.fn();
    const onOpenViews = vi.fn();
    renderTabBar({}, { onSelectChat, onSelectPanel, onOpenViews });

    fireEvent.click(screen.getByRole("button", { name: "Focus" }));
    expect(onSelectPanel).toHaveBeenCalledWith("landscape");

    fireEvent.click(screen.getByRole("button", { name: "Job Map" }));
    expect(onSelectPanel).toHaveBeenCalledWith("jobmap");

    fireEvent.click(screen.getByRole("button", { name: "Brief" }));
    expect(onSelectPanel).toHaveBeenCalledWith("brief");

    fireEvent.click(screen.getByRole("button", { name: "Views" }));
    expect(onOpenViews).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Chat" }));
    expect(onSelectChat).toHaveBeenCalled();
  });
});
