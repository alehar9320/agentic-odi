import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StarterReferencePicker } from "./StarterReferencePicker";

describe("StarterReferencePicker", () => {
  const onSelect = vi.fn();
  const onUseOwn = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders 3 featured references by default", () => {
    render(<StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} />);

    const cards = screen.getAllByRole("listitem");
    expect(cards).toHaveLength(3);
  });

  it("renders 6 references when expanded", () => {
    render(<StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} />);

    fireEvent.click(screen.getByRole("button", { name: /Show 3 more alternatives/ }));
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
  });

  it("collapses back to 3 when 'Show fewer' is clicked", () => {
    render(<StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} />);

    fireEvent.click(screen.getByRole("button", { name: /Show 3 more alternatives/ }));
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
  });

  it("calls onSelect with reference ID when a card is clicked", () => {
    render(<StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} />);

    const firstCard = screen.getAllByRole("listitem")[0];
    fireEvent.click(firstCard);

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("yc-rfs-ai-agent-observability");
  });

  it("calls onSelect with reference ID when Enter key is pressed", () => {
    render(<StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} />);

    const firstCard = screen.getAllByRole("listitem")[0];
    firstCard.focus();
    fireEvent.keyDown(firstCard, { key: "Enter" });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("yc-rfs-ai-agent-observability");
  });

  it("calls onSelect with reference ID when Space key is pressed", () => {
    render(<StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} />);

    const firstCard = screen.getAllByRole("listitem")[0];
    firstCard.focus();
    fireEvent.keyDown(firstCard, { key: " " });

    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith("yc-rfs-ai-agent-observability");
  });

  it("calls onUseOwn when 'I'll enter my own context' is clicked", () => {
    render(<StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} />);

    fireEvent.click(screen.getByRole("button", { name: "I'll enter my own context" }));

    expect(onUseOwn).toHaveBeenCalledTimes(1);
  });

  it("renders reference cards with title, problem, and source link", () => {
    render(<StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} />);

    const firstCard = screen.getAllByRole("listitem")[0];
    expect(firstCard).toHaveTextContent("AI agent observability");
    expect(firstCard).toHaveTextContent("Teams shipping LLM agents");
    expect(firstCard).toHaveTextContent("YC RFS · Winter 2027");
  });

  it("has accessible name for the list", () => {
    render(<StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} />);

    expect(screen.getByRole("list", { name: "Starter references" })).toBeInTheDocument();
  });

  it("applies compact class when compact prop is true", () => {
    const { container } = render(
      <StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} compact />,
    );

    expect(container.firstChild).toHaveClass("starter-picker--compact");
  });

  it("does not apply compact class when compact prop is false", () => {
    const { container } = render(
      <StarterReferencePicker onSelect={onSelect} onUseOwn={onUseOwn} compact={false} />,
    );

    expect(container.firstChild).not.toHaveClass("starter-picker--compact");
  });
});