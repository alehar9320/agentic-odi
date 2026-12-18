// Tests for the vendored Sources element: safe links, domain-initial fallback, and document chips.
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Sources } from "./sources";

const basePart = {
  type: "source" as const,
  sourceType: "url" as const,
  id: "s-1",
};

describe("Sources element", () => {
  it("renders a safe external link with initial fallback and no external favicon fetch", () => {
    render(
      <Sources
        {...basePart}
        url="https://www.strategyn.com/odi"
        title="ODI Research"
        status={{ type: "complete" }}
      />,
    );

    const link = screen.getByRole("link", { name: "ODI Research" });
    expect(link).toHaveAttribute("href", "https://www.strategyn.com/odi");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link.querySelector("img")).toBeNull();
    expect(link.querySelector("[data-slot='source-icon-fallback']")?.textContent).toBe("S");
  });

  it("refuses unsafe URL schemes by rendering non-link provenance text", () => {
    render(
      <Sources
        {...basePart}
        url="javascript:alert(1)"
        title="Blocked target"
        status={{ type: "complete" }}
      />,
    );

    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Blocked target")).toBeInTheDocument();
  });

  it("renders document sources with Source label and filename title tooltip", () => {
    const doc = {
      type: "source" as const,
      sourceType: "document" as const,
      id: "s-2",
      mediaType: "application/json",
      title: "get_jobs — JOB-1",
      filename: "get_jobs",
    };
    const { container } = render(<Sources {...doc} status={{ type: "complete" }} />);

    const chip = container.querySelector(".source-chip");
    expect(chip).toHaveAttribute("title", "get_jobs");
    expect(chip?.textContent).toContain("Source");
    expect(chip?.textContent).toContain("get_jobs — JOB-1");
  });
});
