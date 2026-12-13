import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { Link } from "../types";
import { LinkPreview } from "./LinkPreview";

const INTERNAL_LINK = {
  id: "link-1",
  source_type: "evidence",
  source_id: "ev-1",
  target_type: "outcome",
  target_id: "3f2a1b9c4d",
  relationship_type: "evidence_for",
  created_at: "2026-11-18T00:00:00.000Z",
} as const;

const EXTERNAL_LINK_NO_PREVIEW = {
  id: "link-2",
  source_type: "outcome",
  source_id: "oc-1",
  target_type: "outcome",
  target_id: "oc-2",
  relationship_type: "relates_to",
  external_system: "jira",
  external_id: "PROJ-456",
  created_at: "2026-11-18T00:00:00.000Z",
} as const;

const EXTERNAL_LINK_WITH_PREVIEW = {
  id: "link-3",
  source_type: "evidence",
  source_id: "ev-2",
  target_type: "step",
  target_id: "st-9",
  relationship_type: "evidence_for",
  external_system: "linear",
  external_id: "LIN-12",
  preview: { title: "Onboard the first customer", url: "https://linear.example/LIN-12" },
  created_at: "2026-11-18T00:00:00.000Z",
} as const;

const UNKNOWN_RELATIONSHIP_LINK = {
  id: "link-4",
  source_type: "job",
  source_id: "job-1",
  target_type: "job",
  target_id: "job-2",
  relationship_type: "custom_kind",
  created_at: "2026-11-18T00:00:00.000Z",
} as unknown as Link;

describe("LinkPreview", () => {
  it("renders a plain internal link with label, target type, and short id", () => {
    render(<LinkPreview link={INTERNAL_LINK} />);

    expect(screen.getByText(/evidence for/)).toBeInTheDocument();
    expect(screen.getByText(/outcome/)).toBeInTheDocument();
    // The id is truncated to a short prefix; assert on the prefix rather than
    // the full string, since the ellipsis is part of the rendered text.
    expect(screen.getByText("3f2a1b9c…")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("renders an external badge as plain text when there is no preview url", () => {
    render(<LinkPreview link={EXTERNAL_LINK_NO_PREVIEW} />);

    expect(screen.getByText("jira · PROJ-456")).toBeInTheDocument();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("renders an external badge as an anchor when a preview url exists", () => {
    render(<LinkPreview link={EXTERNAL_LINK_WITH_PREVIEW} />);

    const anchor = screen.getByRole("link", { name: "linear · LIN-12" });
    expect(anchor).toBeInTheDocument();
    expect(anchor).toHaveAttribute("href", "https://linear.example/LIN-12");
    expect(anchor).toHaveAttribute("target", "_blank");
    expect(anchor).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.getByText("Onboard the first customer")).toBeInTheDocument();
  });

  it("uses preview.title in place of the raw target id when present", () => {
    render(<LinkPreview link={EXTERNAL_LINK_WITH_PREVIEW} />);

    expect(screen.getByText("Onboard the first customer")).toBeInTheDocument();
    expect(screen.queryByText("st-9")).toBeNull();
  });

  it("de-snake-cases an unknown relationship_type instead of rendering raw snake_case", () => {
    render(<LinkPreview link={UNKNOWN_RELATIONSHIP_LINK} />);

    // The fallback renders "custom kind", not the raw enum value "custom_kind".
    // The text is split by the arrow, so match on the prose fragment.
    expect(screen.getByText(/custom kind/)).toBeInTheDocument();
    expect(screen.queryByText("custom_kind")).toBeNull();
  });
});