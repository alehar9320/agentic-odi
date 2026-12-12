import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { StarterReferencePicker } from "./StarterReferencePicker";
import { STARTER_REFERENCES } from "./StarterReferencePicker";

const harness = vi.hoisted(() => ({
  state: {
    openSetup: vi.fn(),
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

describe("StarterReferencePicker", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("renders featured references in compact mode", () => {
    render(<StarterReferencePicker compact onSelect={vi.fn()} onStartOwn={vi.fn()} />);

    const featured = STARTER_REFERENCES.filter((r) => r.featured);
    expect(screen.getByRole("region", { name: /starter references/i })).toBeInTheDocument();

    featured.forEach((ref) => {
      expect(screen.getByText(ref.title)).toBeInTheDocument();
    });

    // Should show "more" toggle for non-featured
    const moreCount = STARTER_REFERENCES.filter((r) => !r.featured).length;
    expect(screen.getByText(`${moreCount} more…`)).toBeInTheDocument();

    // Should show own context button
    expect(screen.getByRole("button", { name: /start with my own context/i })).toBeInTheDocument();
  });

  it("expands to show all references when 'more' is clicked", () => {
    render(<StarterReferencePicker compact onSelect={vi.fn()} onStartOwn={vi.fn()} />);

    // Initially only featured
    expect(screen.getByText("AI agents for enterprise workflows")).toBeInTheDocument();
    expect(screen.queryByText("Healthcare admin that patients can audit")).not.toBeInTheDocument();

    // Click "more"
    fireEvent.click(screen.getByText("2 more…"));

    // Now all references should be visible
    STARTER_REFERENCES.forEach((ref) => {
      expect(screen.getByText(ref.title)).toBeInTheDocument();
    });

    // Toggle should change to "Show fewer"
    expect(screen.getByText("Show fewer")).toBeInTheDocument();
  });

  it("collapses back when 'Show fewer' is clicked", () => {
    render(<StarterReferencePicker compact onSelect={vi.fn()} onStartOwn={vi.fn()} />);

    fireEvent.click(screen.getByText("2 more…"));
    expect(screen.getByText("Healthcare admin that patients can audit")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Show fewer"));
    expect(screen.queryByText("Healthcare admin that patients can audit")).not.toBeInTheDocument();
    expect(screen.getByText("2 more…")).toBeInTheDocument();
  });

  it("calls onSelect when a reference is clicked", () => {
    const onSelect = vi.fn();
    render(<StarterReferencePicker compact onSelect={onSelect} onStartOwn={vi.fn()} />);

    fireEvent.click(screen.getByText("AI agents for enterprise workflows"));

    expect(onSelect).toHaveBeenCalledWith(STARTER_REFERENCES[0]);
  });

  it("calls onStartOwn when 'Start with my own context' is clicked", () => {
    const onStartOwn = vi.fn();
    render(<StarterReferencePicker compact onSelect={vi.fn()} onStartOwn={onStartOwn} />);

    fireEvent.click(screen.getByRole("button", { name: /start with my own context/i }));

    expect(onStartOwn).toHaveBeenCalled();
  });

  it("renders source links with correct attributes", () => {
    render(<StarterReferencePicker compact onSelect={vi.fn()} onStartOwn={vi.fn()} />);

    const links = screen.getAllByRole("link", { name: /source:/i });
    expect(links.length).toBe(STARTER_REFERENCES.filter((r) => r.featured).length);

    links.forEach((link) => {
      expect(link).toHaveAttribute("target", "_blank");
      expect(link).toHaveAttribute("rel", "noopener noreferrer");
    });
  });

  it("renders full mode when not compact", () => {
    render(<StarterReferencePicker onSelect={vi.fn()} onStartOwn={vi.fn()} />);

    expect(screen.getByText("Pick a starter reference")).toBeInTheDocument();
    expect(screen.getByText(/explore a familiar problem/i)).toBeInTheDocument();

    // All references should be visible in full mode
    STARTER_REFERENCES.forEach((ref) => {
      expect(screen.getByText(ref.title)).toBeInTheDocument();
      expect(screen.getByText(ref.description)).toBeInTheDocument();
    });
  });
});