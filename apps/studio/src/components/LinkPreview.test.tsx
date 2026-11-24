import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LinkPreview } from "./LinkPreview";
import type { Link } from "../types";

function link(overrides: Partial<Link> = {}): Link {
  return {
    id: "link-1",
    source_type: "evidence",
    source_id: "call-notes",
    target_type: "outcome",
    target_id: "3f2a91c4d7e04b6f9a1c2d3e4f5a6b7c",
    relationship_type: "evidence_for",
    external_system: null,
    external_id: null,
    preview: null,
    created_at: "2026-11-19T00:00:00Z",
    ...overrides,
  };
}

describe("LinkPreview", () => {
  it("renders the relationship, the target type and a short id for an internal link", () => {
    render(<LinkPreview link={link()} />);

    const chip = screen.getByRole("note");
    expect(chip).toHaveTextContent("evidence for");
    expect(chip).toHaveTextContent("outcome");
    expect(chip).toHaveTextContent("3f2a91c4…");
    expect(chip.querySelector(".link-preview__external")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("shows an external badge as plain text when the link has no preview url", () => {
    render(
      <LinkPreview
        link={link({ external_system: "jira", external_id: "PROJ-456" })}
      />,
    );

    expect(screen.getByText("jira · PROJ-456")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("links the external badge only when the preview carries a url", () => {
    render(
      <LinkPreview
        link={link({
          external_system: "jira",
          external_id: "PROJ-456",
          preview: { title: "Ship the ingest", url: "https://example.atlassian.net/browse/PROJ-456" },
        })}
      />,
    );

    const anchor = screen.getByRole("link", { name: "jira · PROJ-456" });
    expect(anchor).toHaveAttribute(
      "href",
      "https://example.atlassian.net/browse/PROJ-456",
    );
    expect(screen.getByRole("note")).toHaveTextContent("Ship the ingest");
    expect(screen.queryByText("3f2a91c4…")).toBeNull();
  });

  it("de-snake-cases a relationship it does not know", () => {
    render(
      <LinkPreview
        link={link({ relationship_type: "serves" as Link["relationship_type"] })}
      />,
    );

    const chip = screen.getByRole("note");
    expect(chip).toHaveTextContent("serves");
    expect(chip.textContent).not.toMatch(/_/);
  });

  it("never renders an empty target", () => {
    render(<LinkPreview link={link({ target_id: "", preview: null })} />);

    expect(screen.getByRole("note")).toHaveTextContent("outcome");
  });

  it("forwards a className onto the chip", () => {
    const { container } = render(<LinkPreview link={link()} className="compact" />);

    expect(container.firstChild).toHaveClass("link-preview", "compact");
  });
});
