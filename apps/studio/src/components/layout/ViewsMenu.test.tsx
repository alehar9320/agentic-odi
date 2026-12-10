import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { useStudio } from "../../state/StudioContext";
import { expectAccessible } from "../../test/axe";
import { ViewsMenu } from "./ViewsMenu";

describe("ViewsMenu", () => {
  it("labels the trigger with Views when no panel is active", () => {
    vi.mocked(useStudio).mockReturnValue({
      activePanel: null,
      openPanel: vi.fn(),
    } as never);

    render(<ViewsMenu />);

    expect(screen.getByRole("button", { name: "Views" })).toBeInTheDocument();
  });

  it("labels the trigger with the active panel label", () => {
    vi.mocked(useStudio).mockReturnValue({
      activePanel: "landscape",
      openPanel: vi.fn(),
    } as never);

    render(<ViewsMenu />);

    expect(screen.getByRole("button", { name: "Where to focus" })).toBeInTheDocument();
  });

  it("opens the menu and dispatches openPanel on selection", async () => {
    const openPanel = vi.fn();
    vi.mocked(useStudio).mockReturnValue({
      activePanel: null,
      openPanel,
    } as never);

    render(<ViewsMenu />);

    fireEvent.click(screen.getByRole("button", { name: "Views" }));

    const item = await screen.findByRole("menuitem", { name: "Decision brief" });
    expect(item).toBeInTheDocument();

    fireEvent.click(item);
    expect(openPanel).toHaveBeenCalledWith("brief");
  });

  it("has no accessibility violations", async () => {
    vi.mocked(useStudio).mockReturnValue({
      activePanel: "dashboard",
      openPanel: vi.fn(),
    } as never);

    const { container } = render(
      <main>
        <h1>Studio</h1>
        <ViewsMenu />
      </main>,
    );
    await expectAccessible(container);
  });
});
