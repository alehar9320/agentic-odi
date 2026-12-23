import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LOCAL_BOARD_NOTE } from "../../lib/canvasProvenance";
import { INTRO_DRAFT_KEY } from "../../lib/intro";
import { featuredStarterReferences, moreStarterReferences } from "../../lib/starterReferences";
import { IntroConversation } from "./IntroConversation";

const harness = vi.hoisted(() => ({
  state: {
    brief: null as unknown,
    canvas: null as unknown,
    boardStoredLocally: false,
    saveBrief: vi.fn(),
    createJob: vi.fn(async () => "JOB-1"),
    updateJob: vi.fn(async () => undefined),
    clearChat: vi.fn(),
    closeSetup: vi.fn(),
    openPanel: vi.fn(),
    pushNotice: vi.fn(),
    pushToast: vi.fn(),
    sendMessage: vi.fn(async () => undefined),
    llmHealth: { healthy: true, message: "ok" },
    settings: { base_url: "http://llm", api_key: "k", model_name: "m", mcp_url: "http://mcp" },
    models: [] as string[],
    modelsLoading: false,
    modelsMessage: null as string | null,
    connectorSuggestions: [],
    presets: [],
    dismissConnectorSuggestion: vi.fn(),
    refreshConnectors: vi.fn(),
    pendingStarterReferenceId: null as string | null,
    clearPendingStarterReference: vi.fn(),
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

const ROLE = "I'm the PM for the deploy tool; the team is four engineers and a designer.";
const CUSTOMER = "The on-call platform engineer at 2am";
const WIN = "Ship a service without hand-copying config";
const FRICTION = "A missed key costs a deploy day";
const EVIDENCE = "Nine onboarding calls, a very angry ticket, and a Slack thread";

const COMPLETE = {
  role: ROLE,
  customer: CUSTOMER,
  win: WIN,
  friction: FRICTION,
  evidence: EVIDENCE,
};

function composer() {
  return screen.getByRole("textbox", { name: /message the studio/i });
}

function reply(text: string) {
  const input = composer();
  fireEvent.change(input, { target: { value: text } });
  fireEvent.keyDown(input, { key: "Enter" });
}

function seedDraft(answers: Record<string, string>) {
  window.localStorage.setItem(
    INTRO_DRAFT_KEY,
    JSON.stringify({ turn: 5, answers, quotes: answers }),
  );
}

beforeEach(() => {
  window.localStorage.clear();
  harness.state.brief = null;
  harness.state.canvas = null;
  harness.state.boardStoredLocally = false;
  harness.state.saveBrief.mockClear();
  harness.state.createJob.mockClear();
  harness.state.updateJob.mockClear();
  harness.state.clearChat.mockClear();
  harness.state.closeSetup.mockClear();
  harness.state.sendMessage.mockClear();
  harness.state.pushToast.mockClear();
  harness.state.pendingStarterReferenceId = null;
  harness.state.clearPendingStarterReference.mockClear();
});

describe("IntroConversation", () => {
  it("asks five questions one at a time and keeps what the agent heard", () => {
    render(<IntroConversation />);

    expect(
      screen.getByText("What are you working on, and what's your part in it?"),
    ).toBeInTheDocument();

    reply(ROLE);
    expect(
      screen.getByText("Who feels the problem first, not the buyer, the person who hits it?"),
    ).toBeInTheDocument();
    expect(screen.getByText(ROLE)).toBeInTheDocument();

    reply(CUSTOMER);
    expect(
      screen.getByText("What are they trying to win in the next quarter?"),
    ).toBeInTheDocument();
    expect(screen.getByText("That is who feels it first.")).toBeInTheDocument();

    reply(WIN);
    expect(screen.getByText("Where does it break today? One sentence is enough.")).toBeInTheDocument();

    reply(FRICTION);
    expect(
      screen.getByText("What do you already have: interview notes, tickets, a Slack thread?"),
    ).toBeInTheDocument();

    reply(EVIDENCE);

    expect(screen.getByRole("heading", { name: "Does this look like you?" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Looks like me" })).toBeInTheDocument();
    expect(screen.getByText("Team: four engineers and a designer")).toBeInTheDocument();
  });

  it("shows the example answers as illustrations, not quick replies", () => {
    render(<IntroConversation />);

    expect(
      screen.getByText(/Examples, not your answers:/),
    ).toBeInTheDocument();
    // The examples are text, never buttons that could store themselves.
    expect(
      screen.queryByRole("button", { name: /I'm the PM for the deploy tool/ }),
    ).toBeNull();
  });

  it("resumes on the same turn after a reload", () => {
    window.localStorage.setItem(
      INTRO_DRAFT_KEY,
      JSON.stringify({
        turn: 2,
        answers: { role: "PM", customer: "Engineers" },
        quotes: { role: "PM", customer: "Engineers" },
      }),
    );

    render(<IntroConversation />);

    expect(
      screen.getByText("What are they trying to win in the next quarter?"),
    ).toBeInTheDocument();
    expect(screen.getAllByText("Engineers").length).toBeGreaterThan(0);
  });

  it("skipping a turn stores nothing and moves on", () => {
    render(<IntroConversation />);

    fireEvent.click(screen.getByRole("button", { name: "Skip this question" }));

    expect(
      screen.getByText("Who feels the problem first, not the buyer, the person who hits it?"),
    ).toBeInTheDocument();
    const draft = JSON.parse(window.localStorage.getItem(INTRO_DRAFT_KEY) ?? "{}");
    expect(draft.turn).toBe(1);
    expect(draft.answers).toEqual({});
  });

  it("closes on Escape without saving the brief", () => {
    render(<IntroConversation />);

    fireEvent.keyDown(window, { key: "Escape" });

    expect(harness.state.closeSetup).toHaveBeenCalledTimes(1);
    expect(harness.state.saveBrief).not.toHaveBeenCalled();
  });

  it("sends a message that is not an answer to the conversation", () => {
    render(<IntroConversation />);

    reply("What is an outcome, exactly?");

    expect(harness.state.closeSetup).toHaveBeenCalledTimes(1);
    expect(harness.state.sendMessage).toHaveBeenCalledWith("What is an outcome, exactly?");
    expect(window.localStorage.getItem(INTRO_DRAFT_KEY)).toBeNull();
  });

  it("saves a summary row on Enter", () => {
    seedDraft(COMPLETE);
    render(<IntroConversation />);

    fireEvent.click(screen.getByRole("button", { name: "Edit customer" }));
    const input = screen.getByRole("textbox", { name: "Customer answer" });
    fireEvent.change(input, { target: { value: "The finance lead closing the books" } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(screen.getByRole("button", { name: "Edit customer" })).toHaveTextContent(
      "The finance lead closing the books",
    );
    const draft = JSON.parse(window.localStorage.getItem(INTRO_DRAFT_KEY) ?? "{}");
    expect(draft.answers.customer).toBe("The finance lead closing the books");
    expect(harness.state.closeSetup).not.toHaveBeenCalled();
  });

  it("cancels a summary edit on Escape without closing the introduction", () => {
    seedDraft(COMPLETE);
    render(<IntroConversation />);

    fireEvent.click(screen.getByRole("button", { name: "Edit customer" }));
    const input = screen.getByRole("textbox", { name: "Customer answer" });
    fireEvent.change(input, { target: { value: "Something else" } });
    fireEvent.keyDown(input, { key: "Escape" });

    expect(screen.getByRole("button", { name: "Edit customer" })).toHaveTextContent(CUSTOMER);
    expect(harness.state.closeSetup).not.toHaveBeenCalled();
  });

  it("writes the brief with role, team, and evidence when accepted", async () => {
    seedDraft(COMPLETE);
    render(<IntroConversation />);

    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    await waitFor(() => expect(harness.state.saveBrief).toHaveBeenCalledTimes(1));
    expect(harness.state.saveBrief).toHaveBeenCalledWith(
      expect.objectContaining({
        role: ROLE,
        team: "four engineers and a designer",
        target_user: CUSTOMER,
        job_statement: WIN,
        core_problem: FRICTION,
        evidence_at_hand: [
          "Nine onboarding calls",
          "a very angry ticket",
          "a Slack thread",
        ],
      }),
    );
    expect(harness.state.createJob).toHaveBeenCalledWith(
      expect.objectContaining({ name: WIN }),
    );
    expect(harness.state.clearChat).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(INTRO_DRAFT_KEY)).toBeNull();
  });

  /**
   * On a deployment with no server, the board a visitor just wrote to is the
   * browser they are standing in. "Context saved" alone reads as "saved on the
   * studio's side", and the next machine then looks like it lost their work.
   */
  it("names the browser store when that is where the context landed", async () => {
    harness.state.boardStoredLocally = true;
    seedDraft(COMPLETE);
    render(<IntroConversation />);

    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    await waitFor(() => expect(harness.state.saveBrief).toHaveBeenCalledTimes(1));
    expect(harness.state.pushToast).toHaveBeenCalledWith(
      "success",
      expect.stringContaining(LOCAL_BOARD_NOTE),
    );
  });

  it("shows a chosen starter reference and records it on the saved brief", async () => {
    harness.state.pendingStarterReferenceId = "REF-yc-rfs-hourly-expert";
    seedDraft(COMPLETE);
    render(<IntroConversation />);

    expect(screen.getByRole("note")).toHaveTextContent("The $15-an-Hour Expert");

    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    await waitFor(() => expect(harness.state.saveBrief).toHaveBeenCalledTimes(1));
    expect(harness.state.saveBrief).toHaveBeenCalledWith(
      expect.objectContaining({
        starter_reference: expect.objectContaining({
          id: "REF-yc-rfs-hourly-expert",
          title: "The $15-an-Hour Expert",
          source_label: "YC Requests for Startups",
          source_url: "https://www.ycombinator.com/rfs",
          batch: "Winter 2027",
        }),
      }),
    );
    expect(harness.state.clearPendingStarterReference).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(INTRO_DRAFT_KEY)).toBeNull();
  });

  it("persists the selected starter reference across a reload mid-introduction", async () => {
    harness.state.pendingStarterReferenceId = "REF-yc-rfs-hourly-expert";
    const first = render(<IntroConversation />);

    expect(screen.getByRole("note")).toHaveTextContent("The $15-an-Hour Expert");
    reply(ROLE);
    reply(CUSTOMER);
    first.unmount();

    // Simulate a page reload where React pendingStarterReferenceId state is lost.
    harness.state.pendingStarterReferenceId = null;
    render(<IntroConversation />);

    expect(screen.getByRole("note")).toHaveTextContent("The $15-an-Hour Expert");

    reply(WIN);
    reply(FRICTION);
    reply(EVIDENCE);

    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    await waitFor(() => expect(harness.state.saveBrief).toHaveBeenCalledTimes(1));
    expect(harness.state.saveBrief).toHaveBeenCalledWith(
      expect.objectContaining({
        starter_reference: expect.objectContaining({
          id: "REF-yc-rfs-hourly-expert",
          title: "The $15-an-Hour Expert",
        }),
      }),
    );
    expect(window.localStorage.getItem(INTRO_DRAFT_KEY)).toBeNull();
  });

  it("does not overwrite a newly selected starter reference with an older draft reference", () => {
    window.localStorage.setItem(
      INTRO_DRAFT_KEY,
      JSON.stringify({
        turn: 1,
        answers: { role: ROLE },
        quotes: { role: ROLE },
        starter_reference: {
          id: "REF-yc-rfs-hourly-expert",
          title: "The $15-an-Hour Expert",
          source_label: "YC Requests for Startups",
          source_url: "https://www.ycombinator.com/rfs",
          batch: "Winter 2027",
        },
      }),
    );
    harness.state.pendingStarterReferenceId = "REF-yc-rfs-ai-for-city-hall";

    render(<IntroConversation />);

    expect(screen.getByRole("note")).toHaveTextContent("AI for City Hall");
    const saved = JSON.parse(window.localStorage.getItem(INTRO_DRAFT_KEY) ?? "{}");
    expect(saved.starter_reference?.id).toBe("REF-yc-rfs-ai-for-city-hall");
  });

  it("clears the starter reference when an unanswered introduction is discarded", () => {
    harness.state.pendingStarterReferenceId = "REF-yc-rfs-hourly-expert";
    render(<IntroConversation />);

    expect(window.localStorage.getItem(INTRO_DRAFT_KEY)).not.toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Explore on my own" }));

    expect(harness.state.clearPendingStarterReference).toHaveBeenCalledTimes(1);
    expect(harness.state.closeSetup).toHaveBeenCalledTimes(1);
    expect(window.localStorage.getItem(INTRO_DRAFT_KEY)).toBeNull();
  });

  it("uses the deterministic starter job id without creating a live job when the canvas is empty", async () => {
    harness.state.pendingStarterReferenceId = "REF-yc-rfs-hourly-expert";
    seedDraft(COMPLETE);
    render(<IntroConversation />);

    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    await waitFor(() => expect(harness.state.saveBrief).toHaveBeenCalledTimes(1));
    expect(harness.state.createJob).not.toHaveBeenCalled();
    expect(harness.state.updateJob).not.toHaveBeenCalled();
    expect(harness.state.saveBrief).toHaveBeenCalledWith(
      expect.objectContaining({
        job_id: "REF-yc-rfs-hourly-expert-JOB",
        starter_reference: expect.objectContaining({ id: "REF-yc-rfs-hourly-expert" }),
      }),
    );
  });

  it("never overwrites or mutates a live canvas that already holds user-created jobs", async () => {
    harness.state.pendingStarterReferenceId = "REF-yc-rfs-hourly-expert";
    harness.state.canvas = {
      jobs: [{ id: "JOB-USER-1", name: "Existing user job" }],
      steps: [],
      outcomes: [],
      evidence: [],
      source: "mcp",
      provenance: { kind: "live", reason: "mcp", generated_at: "2027-01-01T00:00:00.000Z" },
    };
    seedDraft(COMPLETE);
    render(<IntroConversation />);

    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    await waitFor(() => expect(harness.state.saveBrief).toHaveBeenCalledTimes(1));
    expect(harness.state.createJob).not.toHaveBeenCalled();
    expect(harness.state.updateJob).not.toHaveBeenCalled();
    const savedArg = harness.state.saveBrief.mock.calls[0][0] as { job_id?: string };
    expect(savedArg.job_id).toBeUndefined();
  });

  it("uses the starter reference intro answers when a person skips every question and accepts", async () => {
    harness.state.pendingStarterReferenceId = "REF-yc-rfs-hourly-expert";
    window.localStorage.setItem(
      INTRO_DRAFT_KEY,
      JSON.stringify({ turn: 5, answers: {}, quotes: {} }),
    );
    render(<IntroConversation />);

    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    await waitFor(() => expect(harness.state.saveBrief).toHaveBeenCalledTimes(1));
    expect(harness.state.createJob).not.toHaveBeenCalled();
    expect(harness.state.saveBrief).toHaveBeenCalledWith(
      expect.objectContaining({
        job_id: "REF-yc-rfs-hourly-expert-JOB",
        target_user: expect.stringContaining("newly hired rep"),
        starter_reference: expect.objectContaining({ id: "REF-yc-rfs-hourly-expert" }),
      }),
    );
  });

  it("creates a real job instead of updating a retained starter REF-* job_id after leaving reference mode", async () => {
    harness.state.brief = {
      product_name: "Hourly expert",
      target_user: CUSTOMER,
      job_statement: WIN,
      core_problem: FRICTION,
      job_id: "REF-yc-rfs-hourly-expert-JOB",
      starter_reference: undefined,
    };
    harness.state.canvas = {
      jobs: [],
      steps: [],
      outcomes: [],
      evidence: [],
      source: "browser",
      provenance: { kind: "empty", reason: "local_store_empty", generated_at: "2027-01-01T00:00:00.000Z" },
    };
    render(<IntroConversation />);

    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    await waitFor(() => expect(harness.state.saveBrief).toHaveBeenCalledTimes(1));
    expect(harness.state.updateJob).not.toHaveBeenCalled();
    expect(harness.state.createJob).toHaveBeenCalledWith(
      expect.objectContaining({ name: WIN }),
    );
    expect(harness.state.saveBrief).toHaveBeenCalledWith(
      expect.objectContaining({ job_id: "JOB-1" }),
    );
  });

  it("offers three featured starter references before the first question", () => {
    render(<IntroConversation />);

    for (const reference of featuredStarterReferences()) {
      expect(screen.getByText(reference.title)).toBeInTheDocument();
    }
    for (const reference of moreStarterReferences()) {
      expect(screen.queryByText(reference.title)).toBeNull();
    }

    fireEvent.click(screen.getByRole("button", { name: /show 3 more alternatives/i }));

    for (const reference of moreStarterReferences()) {
      expect(screen.getByText(reference.title)).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole("button", { name: /show fewer/i }));

    for (const reference of moreStarterReferences()) {
      expect(screen.queryByText(reference.title)).toBeNull();
    }

    expect(
      screen.getByText("What are you working on, and what's your part in it?"),
    ).toBeInTheDocument();
  });

  it("returns to the standard questions when the picker is dismissed", () => {
    render(<IntroConversation />);

    fireEvent.click(screen.getByRole("button", { name: /i'll enter my own context/i }));

    expect(screen.queryByText("The $15-an-Hour Expert")).toBeNull();
    expect(
      screen.getByText("What are you working on, and what's your part in it?"),
    ).toBeInTheDocument();
    expect(composer()).toHaveFocus();
  });

  it("pre-fills the summary from a chosen reference and saves it with that reference", async () => {
    render(<IntroConversation />);

    const [first] = featuredStarterReferences();
    fireEvent.click(screen.getByText(first.title));

    expect(screen.getByRole("heading", { name: "Does this look like you?" })).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(first.title);
    for (const value of Object.values(first.introAnswers)) {
      expect(screen.getByText(value)).toBeInTheDocument();
    }

    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    await waitFor(() => expect(harness.state.saveBrief).toHaveBeenCalledTimes(1));
    expect(harness.state.createJob).not.toHaveBeenCalled();
    expect(harness.state.saveBrief).toHaveBeenCalledWith(
      expect.objectContaining({
        job_id: `${first.id}-JOB`,
        target_user: expect.stringContaining("newly hired rep"),
        starter_reference: expect.objectContaining({
          id: first.id,
          title: first.title,
          source_label: "YC Requests for Startups",
          source_url: "https://www.ycombinator.com/rfs",
          batch: "Winter 2027",
        }),
      }),
    );
    expect(window.localStorage.getItem(INTRO_DRAFT_KEY)).toBeNull();
  });

  it("never shows the picker when editing an existing brief", () => {
    harness.state.brief = {
      product_name: "Deploy tool",
      target_user: CUSTOMER,
      job_statement: WIN,
      core_problem: FRICTION,
      role: ROLE,
      evidence_at_hand: [EVIDENCE],
    };
    render(<IntroConversation />);

    expect(screen.getByRole("heading", { name: "Does this look like you?" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /show 3 more alternatives/i })).toBeNull();
  });

  it("does not show the picker when a starter reference is already recorded", () => {
    window.localStorage.setItem(
      INTRO_DRAFT_KEY,
      JSON.stringify({
        turn: 0,
        answers: {},
        quotes: {},
        starter_reference: {
          id: "REF-yc-rfs-hourly-expert",
          title: "The $15-an-Hour Expert",
          source_label: "YC Requests for Startups",
          source_url: "https://www.ycombinator.com/rfs",
          batch: "Winter 2027",
        },
      }),
    );
    render(<IntroConversation />);

    expect(screen.getByRole("note")).toHaveTextContent("The $15-an-Hour Expert");
    expect(screen.queryByRole("button", { name: /show 3 more alternatives/i })).toBeNull();
  });

  it("preserves updateJob for an existing non-starter user job on the live canvas", async () => {
    harness.state.brief = {
      product_name: "Deploy tool",
      target_user: CUSTOMER,
      job_statement: WIN,
      core_problem: FRICTION,
      job_id: "JOB-USER-42",
    };
    harness.state.canvas = {
      jobs: [{ id: "JOB-USER-42", name: "Earlier job name" }],
      steps: [],
      outcomes: [],
      evidence: [],
      source: "local",
      provenance: { kind: "live", reason: "local", generated_at: "2027-01-01T00:00:00.000Z" },
    };
    seedDraft(COMPLETE);
    render(<IntroConversation />);

    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    await waitFor(() => expect(harness.state.saveBrief).toHaveBeenCalledTimes(1));
    expect(harness.state.createJob).not.toHaveBeenCalled();
    expect(harness.state.updateJob).toHaveBeenCalledWith(
      "JOB-USER-42",
      expect.objectContaining({ name: WIN }),
    );
    expect(harness.state.saveBrief).toHaveBeenCalledWith(
      expect.objectContaining({ job_id: "JOB-USER-42" }),
    );
  });
});
