import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ONBOARDING_STORAGE_KEY } from "./storage";
import {
  SAMPLE_EVIDENCE_ID,
  SAMPLE_JOB_ID,
  SAMPLE_JOB_NAME,
  SAMPLE_OUTCOME_IDS,
  SAMPLE_OUTCOME_ID,
  SAMPLE_QUOTE,
  SAMPLE_STEP_ID,
} from "../lib/sampleLoop";

const studio = vi.hoisted(() => ({
  openPanel: vi.fn(),
  canvasState: { kind: "ready", data: null } as { kind: string; data: unknown },
  deleteEvidence: vi.fn<(id: string) => Promise<void>>(async () => {}),
  deleteOutcome: vi.fn<(id: string) => Promise<void>>(async () => {}),
  deleteStep: vi.fn<(id: string) => Promise<void>>(async () => {}),
  deleteJob: vi.fn<(id: string) => Promise<void>>(async () => {}),
}));

vi.mock("../state/StudioContext", () => ({
  useStudio: () => studio,
}));

import { FirstRunWizard } from "./FirstRunWizard";
import { OnboardingProvider } from "./OnboardingProvider";
import { SCENES } from "./content";
import { useOnboarding } from "./context";

function TourOpener() {
  const { openTour } = useOnboarding();
  return (
    <button type="button" onClick={openTour}>
      Show me around
    </button>
  );
}

function renderWizard(enabled = true) {
  const utils = render(
    <OnboardingProvider enabled={enabled}>
      <FirstRunWizard />
      <TourOpener />
    </OnboardingProvider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Show me around" }));
  return utils;
}

function renderClosed(enabled = true) {
  return render(
    <OnboardingProvider enabled={enabled}>
      <FirstRunWizard />
      <TourOpener />
    </OnboardingProvider>,
  );
}

function seed(record: Record<string, unknown>) {
  window.localStorage.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(record));
}

function stored() {
  const raw = window.localStorage.getItem(ONBOARDING_STORAGE_KEY);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

function heading() {
  return screen.getByRole("heading", { level: 2 });
}

function continueButton() {
  return screen.getByRole("button", { name: "Continue" });
}

/** Walk the two scored scenes to land on the third. */
function walkToPlace() {
  fireEvent.click(continueButton());
  fireEvent.click(continueButton());
  expect(heading()).toHaveTextContent(SCENES[2].title);
}

describe("FirstRunWizard", () => {
  beforeEach(() => {
    window.localStorage.clear();
    studio.openPanel.mockClear();
    studio.canvasState = { kind: "ready", data: null };
    studio.deleteEvidence.mockClear();
    studio.deleteOutcome.mockClear();
    studio.deleteStep.mockClear();
    studio.deleteJob.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("never opens by itself, even on a fresh run", () => {
    renderClosed();

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(stored()).toBeNull();
  });

  it("greets a user who asks for the tour and focuses the scene heading", () => {
    renderWizard();

    expect(screen.getByRole("dialog")).toHaveAttribute("aria-modal", "true");
    expect(heading()).toHaveTextContent(SCENES[0].title);
    expect(heading()).toHaveFocus();
  });

  it("walks three scenes in order and never shows a connection checklist", () => {
    renderWizard();

    expect(heading()).toHaveTextContent(SCENES[0].title);
    expect(screen.queryByText(/API key/i)).toBeNull();

    fireEvent.click(continueButton());
    expect(heading()).toHaveTextContent(SCENES[1].title);

    fireEvent.click(continueButton());
    expect(heading()).toHaveTextContent(SCENES[2].title);
    expect(screen.queryByText(/API key/i)).toBeNull();
  });

  it("shows three scene dots, one per scene", () => {
    renderWizard();
    expect(document.querySelectorAll(".wizard-progress__item")).toHaveLength(
      SCENES.length,
    );
  });

  it("labels the sample in every scene", () => {
    renderWizard();
    expect(screen.getByText("Sample")).toBeInTheDocument();

    fireEvent.click(continueButton());
    expect(screen.getByText("Sample")).toBeInTheDocument();

    fireEvent.click(continueButton());
    // The landscape scene carries its own sample badge as well.
    expect(screen.getAllByText("Sample").length).toBeGreaterThan(0);
  });

  it("refuses the workaround and the solution by name, then reveals the job", () => {
    renderWizard();

    expect(screen.getByText(new RegExp(SAMPLE_QUOTE.slice(0, 24)))).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Keep a spreadsheet of config keys/ }));
    expect(screen.getByText(/workaround the customer already uses/)).toBeInTheDocument();
    expect(screen.queryByText(SAMPLE_JOB_NAME)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Ship a dashboard with a live status/ }));
    expect(screen.getByText(/That is a solution/)).toBeInTheDocument();
    expect(screen.queryByText(SAMPLE_JOB_NAME)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Minimize the time it takes/ }));
    expect(screen.getByText(SAMPLE_JOB_NAME)).toBeInTheDocument();
  });

  it("chooses a paraphrase with the 1/2/3 keys", () => {
    renderWizard();

    fireEvent.keyDown(window, { key: "2" });

    expect(screen.getByText(SAMPLE_JOB_NAME)).toBeInTheDocument();
  });

  it("computes the score from two numbers and flips the verdict at the threshold", () => {
    renderWizard();
    fireEvent.click(continueButton());

    expect(screen.getByText("Importance 9, plus the 6-point gap, is 15.")).toBeInTheDocument();
    expect(screen.getByText("15")).toBeInTheDocument();
    expect(screen.getByText(/Underserved/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Satisfaction/), { target: { value: "9" } });

    expect(screen.getByText("Importance 9, with no gap, is 9.")).toBeInTheDocument();
    expect(screen.getByText("9")).toBeInTheDocument();
    expect(screen.getByText(/Served/)).toBeInTheDocument();
  });

  it("continues from a slider with Enter", () => {
    renderWizard();
    fireEvent.click(continueButton());

    fireEvent.keyDown(screen.getByLabelText(/Satisfaction/), { key: "Enter" });

    expect(heading()).toHaveTextContent(SCENES[2].title);
  });

  it("works offline: every scene renders with fetch throwing", () => {
    vi.stubGlobal("fetch", () => {
      throw new Error("offline");
    });
    renderWizard();

    expect(heading()).toHaveTextContent(SCENES[0].title);
    fireEvent.click(continueButton());
    expect(heading()).toHaveTextContent(SCENES[1].title);
    fireEvent.click(continueButton());
    expect(heading()).toHaveTextContent(SCENES[2].title);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
  });

  it("skips one scene without ending the tour", () => {
    renderWizard();

    fireEvent.click(screen.getByRole("button", { name: "Skip this scene" }));

    expect(heading()).toHaveTextContent(SCENES[1].title);
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(stored()).toMatchObject({ status: "open", scene: 1 });
  });

  it("keeps both skip controls visible in every scene", () => {
    renderWizard();
    for (let index = 0; index < SCENES.length; index += 1) {
      expect(screen.getByRole("button", { name: "Skip the tour" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Skip this scene" })).toBeInTheDocument();
      if (index < SCENES.length - 1) {
        fireEvent.click(continueButton());
      }
    }
  });

  it("skips the whole tour on request and remembers it", () => {
    const { unmount } = renderWizard();

    fireEvent.click(screen.getByRole("button", { name: "Skip the tour" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(stored()).toMatchObject({ status: "skipped" });
    expect(studio.openPanel).not.toHaveBeenCalled();

    unmount();
    renderClosed();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("skips with Escape", () => {
    renderWizard();

    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(stored()).toMatchObject({ status: "skipped" });
  });

  it("keeps Tab inside the dialog", () => {
    renderWizard();
    const dialog = screen.getByRole("dialog");
    const focusables = dialog.querySelectorAll<HTMLElement>(
      "button, [href], input, select, textarea",
    );
    const last = focusables[focusables.length - 1];
    last.focus();

    fireEvent.keyDown(dialog, { key: "Tab" });

    expect(dialog.contains(document.activeElement)).toBe(true);
    expect(document.activeElement).toBe(focusables[0]);
  });

  it("resumes an unfinished tour where it stopped", () => {
    seed({ status: "open", scene: 1, version: 2 });
    renderWizard();

    expect(heading()).toHaveTextContent(SCENES[1].title);
  });

  it("starts from the first scene once the tour is finished", () => {
    seed({ status: "done", scene: 2, version: 2 });
    renderWizard();

    expect(heading()).toHaveTextContent(SCENES[0].title);
  });

  it("overwrites the old four-step record instead of migrating it", () => {
    seed({ status: "active", step: 2, goal: "pressure-test", version: 1 });
    renderWizard();

    expect(heading()).toHaveTextContent(SCENES[0].title);
  });

  it("persists only the status and the scene, never a scene answer", () => {
    renderWizard();
    fireEvent.click(screen.getByRole("button", { name: /Minimize the time it takes/ }));

    expect(stored()).toEqual({ status: "open", scene: 0, version: 2 });
  });

  it("removes every sample record when she starts her own", async () => {
    renderWizard();
    walkToPlace();

    fireEvent.click(screen.getByRole("button", { name: "Start with my own" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const removed = [
      ...studio.deleteEvidence.mock.calls.map((call) => call[0]),
      ...studio.deleteOutcome.mock.calls.map((call) => call[0]),
      ...studio.deleteStep.mock.calls.map((call) => call[0]),
      ...studio.deleteJob.mock.calls.map((call) => call[0]),
    ];
    const expected = [SAMPLE_EVIDENCE_ID, ...SAMPLE_OUTCOME_IDS, SAMPLE_STEP_ID, SAMPLE_JOB_ID];
    expect([...removed].sort()).toEqual([...expected].sort());
    expect(studio.openPanel).toHaveBeenCalledWith("landscape");
    expect(stored()).toMatchObject({ status: "done" });
  });

  it("keeps the marked sample when she keeps it", async () => {
    renderWizard();
    walkToPlace();

    fireEvent.click(screen.getByRole("button", { name: "Keep the sample to poke at" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(studio.deleteOutcome).not.toHaveBeenCalled();
    expect(studio.deleteEvidence).not.toHaveBeenCalled();
    expect(studio.deleteStep).not.toHaveBeenCalled();
    expect(studio.deleteJob).not.toHaveBeenCalled();
    expect(studio.openPanel).toHaveBeenCalledWith("landscape");
    expect(stored()).toMatchObject({ status: "done", scene: 2 });
  });

  it("only removes the sample ids the tour made", async () => {
    studio.canvasState = {
      kind: "ready",
      data: {
        jobs: [
          { id: SAMPLE_JOB_ID, name: "Sample brief" },
          { id: "JOB-MINE", name: "A job I made" },
        ],
        steps: [{ id: SAMPLE_STEP_ID, job_id: SAMPLE_JOB_ID, name: "Sample step" }],
        outcomes: [{ id: SAMPLE_OUTCOME_ID, job_id: SAMPLE_JOB_ID, statement: "Sample" }],
        evidence: [{ id: SAMPLE_EVIDENCE_ID, content: "Sample" }],
        source: "local",
      },
    };
    renderWizard();
    walkToPlace();

    fireEvent.click(screen.getByRole("button", { name: "Start with my own" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const jobsRemoved = studio.deleteJob.mock.calls.map((call) => call[0]);
    expect(jobsRemoved).toContain(SAMPLE_JOB_ID);
    expect(jobsRemoved).not.toContain("JOB-MINE");
  });

  it("stays completely inert when the feature flag is off", () => {
    renderWizard(false);

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(stored()).toBeNull();
  });
});
