import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { expectAccessible } from "../../test/axe";
import { featuredStarterReferences, moreStarterReferences } from "../../lib/starterReferences";
import { StarterReferencePicker } from "./StarterReferencePicker";

describe("StarterReferencePicker", () => {
  it("shows three featured references and expands to the rest", () => {
    render(<StarterReferencePicker onSelect={vi.fn()} onUseOwn={vi.fn()} />);

    for (const reference of featuredStarterReferences()) {
      expect(screen.getByText(reference.title)).toBeTruthy();
    }
    for (const reference of moreStarterReferences()) {
      expect(screen.queryByText(reference.title)).toBeNull();
    }

    fireEvent.click(screen.getByRole("button", { name: /show 3 more alternatives/i }));

    for (const reference of moreStarterReferences()) {
      expect(screen.getByText(reference.title)).toBeTruthy();
    }

    fireEvent.click(screen.getByRole("button", { name: /show fewer/i }));

    for (const reference of moreStarterReferences()) {
      expect(screen.queryByText(reference.title)).toBeNull();
    }
  });

  it("hands the chosen reference to the caller", () => {
    const onSelect = vi.fn();
    render(<StarterReferencePicker onSelect={onSelect} onUseOwn={vi.fn()} />);

    const [first] = featuredStarterReferences();
    fireEvent.click(screen.getByText(first.title));

    expect(onSelect).toHaveBeenCalledWith(first);
  });

  it("offers a way to enter one's own context", () => {
    const onUseOwn = vi.fn();
    render(<StarterReferencePicker onSelect={vi.fn()} onUseOwn={onUseOwn} />);

    fireEvent.click(screen.getByRole("button", { name: /i'll enter my own context/i }));

    expect(onUseOwn).toHaveBeenCalledTimes(1);
  });

  it("passes the axe sweep", async () => {
    const { container } = render(
      <main>
        <h1>Starter references</h1>
        <StarterReferencePicker onSelect={vi.fn()} onUseOwn={vi.fn()} />
      </main>,
    );

    await expectAccessible(container);
  });

  it("states a type on every button", () => {
    const { container } = render(
      <StarterReferencePicker onSelect={vi.fn()} onUseOwn={vi.fn()} />,
    );

    for (const button of Array.from(container.querySelectorAll("button"))) {
      expect(button.getAttribute("type")).toBe("button");
    }
  });
});
