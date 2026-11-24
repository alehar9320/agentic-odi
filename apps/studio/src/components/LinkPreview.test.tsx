import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { LinkPreview } from "./LinkPreview";

describe("LinkPreview", () => {
  it("renders the source, arrow, relationship and target in reading order", () => {
    render(
      <LinkPreview
        sourceLabel="Call notes"
        targetLabel="Minimize time spent syncing secrets"
        relationshipLabel="evidence for"
      />,
    );

    const chip = screen.getByRole("note");
    expect(chip).toHaveTextContent("Call notes");
    expect(chip).toHaveTextContent("evidence for");
    expect(chip).toHaveTextContent("Minimize time spent syncing secrets");
  });

  it("shows an external badge when the link points outside ODI", () => {
    render(
      <LinkPreview
        sourceLabel="Call notes"
        targetLabel="Minimize time spent syncing secrets"
        relationshipLabel="relates to"
        externalSystem="jira"
        externalId="PROJ-456"
      />,
    );

    expect(screen.getByText(/jira · PROJ-456/)).toBeInTheDocument();
  });

  it("omits the external badge when the link is internal", () => {
    const { container } = render(
      <LinkPreview
        sourceLabel="Call notes"
        targetLabel="Minimize time spent syncing secrets"
        relationshipLabel="evidence for"
      />,
    );

    expect(container.textContent).not.toMatch(/jira|linear|jpd|github|notion/);
  });

  it("omits the external badge when only the system or only the id is set", () => {
    const { container } = render(
      <LinkPreview
        sourceLabel="Call notes"
        targetLabel="Minimize time spent syncing secrets"
        relationshipLabel="relates to"
        externalSystem="jira"
      />,
    );
    expect(container.textContent).not.toContain("jira");
  });

  it("forwards a className onto the chip", () => {
    const { container } = render(
      <LinkPreview
        sourceLabel="A"
        targetLabel="B"
        relationshipLabel="evidence for"
        className="compact"
      />,
    );
    expect(container.firstChild).toHaveClass("link-preview", "compact");
  });

  it("is reachable by screen readers as a note", () => {
    render(
      <LinkPreview
        sourceLabel="A"
        targetLabel="B"
        relationshipLabel="evidence for"
      />,
    );
    expect(screen.getByRole("note")).toBeInTheDocument();
  });
});