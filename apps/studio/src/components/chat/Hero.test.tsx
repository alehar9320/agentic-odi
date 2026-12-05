import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Job, Outcome, Evidence, Step, StudioBrief } from "../../types";

const studio = vi.hoisted(() => ({
  displayName: "Test User",
  canvas: { jobs: [] as Job[], outcomes: [] as Outcome[], evidence: [] as Evidence[], steps: [] as Step[], source: "local" as const },
  llmHealth: { healthy: true as boolean | null, message: "ok" },
  brief: null as StudioBrief | null,
  openSetup: vi.fn(),
  openPanel: vi.fn(),
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => studio,
}));

import { Hero } from "./Hero";
import { OnboardingProvider } from "../../onboarding/OnboardingProvider";
import { useOnboarding } from "../../onboarding/context";

function TourOpener() {
  const { enabled, openTour } = useOnboarding();
  if (!enabled) {
    return null;
  }
  return (
    <button type="button" onClick={openTour}>
      Show me around
    </button>
  );
}

function renderHero(brief: StudioBrief | null = null, jobs: Job[] = [], tourEnabled = true) {
  studio.brief = brief;
  studio.canvas = { jobs, outcomes: [], evidence: [], steps: [], source: "local" };
  studio.openSetup.mockClear();
  studio.openPanel.mockClear();

  return render(
    <OnboardingProvider enabled={tourEnabled}>
      <Hero />
      <TourOpener />
    </OnboardingProvider>,
  );
}

describe("Hero", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows starter references when empty (no brief, no jobs)", () => {
    renderHero(null, []);

    // Should show the starter picker
    expect(screen.getByRole("list", { name: "Starter references" })).toBeInTheDocument();
    // Should show 3 featured references
    const cards = screen.getAllByRole("listitem");
    expect(cards).toHaveLength(3);
    // Should show toggle for more
    expect(screen.getByRole("button", { name: /Show 3 more alternatives/ })).toBeInTheDocument();
    // Should show "I'll enter my own context"
    expect(screen.getByRole("button", { name: "I'll enter my own context" })).toBeInTheDocument();
    // Should NOT show the hero aside buttons
    expect(screen.queryByRole("button", { name: /Start with you and your team/ })).not.toBeInTheDocument();
  });

  it("hides starter references when brief exists", () => {
    renderHero(
      { product_name: "Test Product", product_url: undefined, target_user: "Test User", job_statement: "Test Job", core_problem: "Test Problem", role: undefined, team: undefined, evidence_at_hand: undefined, job_id: undefined, v2mom: undefined, starter_reference: undefined },
      [],
    );

    // Should NOT show the starter picker
    expect(screen.queryByRole("list", { name: "Starter references" })).not.toBeInTheDocument();
    // Should show the hero aside buttons
    expect(screen.getByRole("button", { name: "Edit context" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open your dashboard" })).toBeInTheDocument();
  });

  it("hides starter references when jobs exist", () => {
    renderHero(null, [{ id: "JOB-1", name: "Test Job" }]);

    // Should NOT show the starter picker
    expect(screen.queryByRole("list", { name: "Starter references" })).not.toBeInTheDocument();
    // Should show the hero aside buttons
    expect(screen.getByRole("button", { name: "Start with you and your team" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open your dashboard" })).toBeInTheDocument();
  });

  it("calls openSetup with reference ID when a starter reference is selected", () => {
    renderHero(null, []);

    // Click the first starter reference card
    const firstCard = screen.getAllByRole("listitem")[0];
    fireEvent.click(firstCard);

    expect(studio.openSetup).toHaveBeenCalledTimes(1);
    expect(studio.openSetup).toHaveBeenCalledWith(expect.any(String)); // Should be called with a reference ID
  });

  it("calls openSetup without arguments when 'I'll enter my own context' is clicked", () => {
    renderHero(null, []);

    fireEvent.click(screen.getByRole("button", { name: "I'll enter my own context" }));

    expect(studio.openSetup).toHaveBeenCalledTimes(1);
    expect(studio.openSetup).toHaveBeenCalledWith(); // No arguments
  });

  it("shows tour button when tour is enabled", () => {
    renderHero(null, [], true);

    expect(screen.getByRole("button", { name: "Show me around" })).toBeInTheDocument();
  });

  it("hides tour button when tour is disabled", () => {
    // Need a brief so hero__aside is rendered (not starter references)
    renderHero(
      { product_name: "Test Product", product_url: undefined, target_user: "Test User", job_statement: "Test Job", core_problem: "Test Problem", role: undefined, team: undefined, evidence_at_hand: undefined, job_id: undefined, v2mom: undefined, starter_reference: undefined },
      [],
      false
    );

    expect(screen.queryByRole("button", { name: "Show me around" })).not.toBeInTheDocument();
  });

  it("renders reference cards with title, problem, and source link", () => {
    renderHero(null, []);

    const cards = screen.getAllByRole("listitem");
    expect(cards[0]).toHaveTextContent("AI agent observability");
    expect(cards[0]).toHaveTextContent("Teams shipping LLM agents");
    expect(cards[0]).toHaveTextContent("YC RFS · Winter 2027");
  });

  it("toggles to show more references when 'Show more' is clicked", () => {
    renderHero(null, []);

    // Initially 3 cards
    expect(screen.getAllByRole("listitem")).toHaveLength(3);

    // Click show more
    fireEvent.click(screen.getByRole("button", { name: /Show 3 more alternatives/ }));

    // Should now show 6 cards
    expect(screen.getAllByRole("listitem")).toHaveLength(6);
    expect(screen.getByRole("button", { name: "Show fewer" })).toBeInTheDocument();
  });

  it("toggles back to show fewer references when 'Show fewer' is clicked", () => {
    renderHero(null, []);

    fireEvent.click(screen.getByRole("button", { name: /Show 3 more alternatives/ }));
    expect(screen.getAllByRole("listitem")).toHaveLength(6);

    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("button", { name: /Show 3 more alternatives/ })).toBeInTheDocument();
  });

  it("cards are keyboard accessible (Enter key)", () => {
    renderHero(null, []);

    const firstCard = screen.getAllByRole("listitem")[0];
    firstCard.focus();
    fireEvent.keyDown(firstCard, { key: "Enter" });

    expect(studio.openSetup).toHaveBeenCalledTimes(1);
  });

  it("cards are keyboard accessible (Space key)", () => {
    renderHero(null, []);

    const firstCard = screen.getAllByRole("listitem")[0];
    firstCard.focus();
    fireEvent.keyDown(firstCard, { key: " " });

    expect(studio.openSetup).toHaveBeenCalledTimes(1);
  });
});