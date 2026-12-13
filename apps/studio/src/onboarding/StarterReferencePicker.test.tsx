import { render, screen, fireEvent } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { StarterReferencePicker, type StarterReference } from "./StarterReferencePicker";

describe("StarterReferencePicker", () => {
  const mockOnSelect = vi.fn();
  const mockOnStartOwn = vi.fn();

  it("renders featured references in compact mode", () => {
    render(<StarterReferencePicker mode="compact" onSelect={mockOnSelect} onStartOwn={mockOnStartOwn} />);

    // Should show 3 featured references
    expect(screen.getByText("AI developer tools that actually reduce toil")).toBeInTheDocument();
    expect(screen.getByText("B2B SaaS pricing that matches customer value")).toBeInTheDocument();
    expect(screen.getByText("Clinical trial recruiting that finds patients faster")).toBeInTheDocument();

    // Should show "Start with my own context" button
    expect(screen.getByText("Start with my own context")).toBeInTheDocument();

    // Should show toggle for more references
    expect(screen.getByText("Show all 7 references")).toBeInTheDocument();
  });

  it("renders all references in full mode", () => {
    render(<StarterReferencePicker mode="full" onSelect={mockOnSelect} onStartOwn={mockOnStartOwn} />);

    // Should show all 7 references
    expect(screen.getByText("AI developer tools that actually reduce toil")).toBeInTheDocument();
    expect(screen.getByText("B2B SaaS pricing that matches customer value")).toBeInTheDocument();
    expect(screen.getByText("Clinical trial recruiting that finds patients faster")).toBeInTheDocument();
    expect(screen.getByText("Construction project visibility for owners")).toBeInTheDocument();
    expect(screen.getByText("Government procurement that doesn't take 18 months")).toBeInTheDocument();
    expect(screen.getByText("Legacy code modernization without the rewrite risk")).toBeInTheDocument();
    expect(screen.getByText("Supply chain visibility beyond tier 1")).toBeInTheDocument();

    // Should show "Start with my own context" button
    expect(screen.getByText("Start with my own context")).toBeInTheDocument();

    // Should show note (text may be split across elements)
    expect(screen.getByText(/Each reference is a real YC Request for Startups topic/)).toBeInTheDocument();
  });

  it("calls onSelect when a reference is clicked", () => {
    render(<StarterReferencePicker mode="full" onSelect={mockOnSelect} onStartOwn={mockOnStartOwn} />);

    fireEvent.click(screen.getByText("AI developer tools that actually reduce toil"));

    expect(mockOnSelect).toHaveBeenCalledTimes(1);
    const calledRef = mockOnSelect.mock.calls[0][0] as StarterReference;
    expect(calledRef.id).toBe("ai-dev-tools");
    expect(calledRef.title).toBe("AI developer tools that actually reduce toil");
  });

  it("calls onStartOwn when 'Start with my own context' is clicked", () => {
    render(<StarterReferencePicker mode="compact" onSelect={mockOnSelect} onStartOwn={mockOnStartOwn} />);

    fireEvent.click(screen.getByText("Start with my own context"));

    expect(mockOnStartOwn).toHaveBeenCalledTimes(1);
  });

  it("toggles expanded view in compact mode", () => {
    render(<StarterReferencePicker mode="compact" onSelect={mockOnSelect} onStartOwn={mockOnStartOwn} />);

    // Initially shows "Show all 7 references"
    expect(screen.getByText("Show all 7 references")).toBeInTheDocument();

    // Click toggle
    fireEvent.click(screen.getByText("Show all 7 references"));

    // Now shows "Show fewer" and all references
    expect(screen.getByText("Show fewer")).toBeInTheDocument();
    expect(screen.getByText("Construction project visibility for owners")).toBeInTheDocument();
  });
});