import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { allStarterReferences, featuredStarterReferences } from "../../lib/starterReferences";
import { StarterReferencePicker } from "./StarterReferencePicker";

function renderPicker(compact = false) {
  const onSelect = vi.fn();
  const onUseOwn = vi.fn();
  render(<StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} compact={compact} />);
  return { onSelect, onUseOwn };
}

describe("StarterReferencePicker", () => {
  it("shows exactly the three featured references first", () => {
    renderPicker();

    const cards = screen.getAllByRole("button", { name: /YC RFS · Winter 2027/ });
    expect(cards).toHaveLength(3);
    expect(featuredStarterReferences()).toHaveLength(3);
  });

  it("reveals the remaining alternatives and collapses back", async () => {
    renderPicker();

    await userEvent.click(
      screen.getByRole("button", { name: "Show 3 more alternatives" }),
    );
    expect(screen.getAllByRole("button", { name: /YC RFS · Winter 2027/ })).toHaveLength(
      allStarterReferences().length,
    );

    await userEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.getAllByRole("button", { name: /YC RFS · Winter 2027/ })).toHaveLength(3);
  });

  it("hands the chosen reference back to the caller", async () => {
    const { onSelect } = renderPicker();

    const [first] = featuredStarterReferences();
    await userEvent.click(screen.getByRole("button", { name: (name: string) => name.includes(first.title) }));

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0]).toMatchObject({
      id: first.id,
      source_url: "https://www.ycombinator.com/rfs",
    });
  });

  it("lets someone leave for their own context", async () => {
    const { onUseOwn } = renderPicker();

    await userEvent.click(screen.getByRole("button", { name: "I'll enter my own context" }));

    expect(onUseOwn).toHaveBeenCalledTimes(1);
  });

  it("keeps every control a plain button", () => {
    renderPicker(true);

    for (const button of screen.getAllByRole("button")) {
      expect(button.getAttribute("type")).toBe("button");
    }
  });
});
