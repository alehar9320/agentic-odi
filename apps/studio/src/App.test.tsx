import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import App from "./App";
import {
  fetchCanvas,
  fetchConfig,
  fetchConversationTree,
  fetchLatestConversation,
  fetchUnreadSignalCount,
  healthLlm,
  listConversations,
  saveModelKey,
} from "./api/studioApi";
import { PROBE_BASE_MS, PROBE_JITTER } from "./state/scheduleProbe";

const customizeMock = vi.hoisted(() => ({ throwError: false }));

vi.mock("./components/customize/CustomizePage", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./components/customize/CustomizePage")>();
  return {
    ...actual,
    CustomizePage: () => {
      if (customizeMock.throwError) {
        throw new Error("customize exploded");
      }
      return <actual.CustomizePage />;
    },
  };
});

vi.mock("./api/studioApi", () => {
  const mockedApi = {
  fetchOutcomeHistory: vi.fn(async () => []),
  fetchOutcomeInterval: vi.fn(async () => ({ outcome_id: "", band: null })),
  fetchOutcomeAlternatives: vi.fn(async () => []),
  fetchExistingSolution: vi.fn(async () => "no_link_at_all"),
  fetchAlternativeLinks: vi.fn(async () => []),
  fetchConfig: vi.fn(async () => ({
    base_url: "http://localhost:8001/v1",
    api_key: "local",
    model_name: "local-tools-model",
    mcp_url: "http://localhost:8000/mcp",
  })),
  fetchCanvas: vi.fn(async () => ({
    jobs: [{ id: "JOB-402", name: "Propagate secrets" }],
    steps: [],
    outcomes: [
      {
        id: "O-1",
        job_id: "JOB-402",
        statement: "Minimize the time it takes to propagate secrets",
        importance: 9.2,
        satisfaction: 3.1,
        opportunity_score: 15.3,
      },
    ],
    source: "local" as const,
  })),
  saveModelKey: vi.fn(async () => ({
    configured: true,
    set_at: "2026-11-21T00:00:00+00:00",
  })),
  fetchModelCatalog: vi.fn(async () => ({
    selection: "auto",
    priority_order: ["local"],
    active: {
      mode: "auto",
      tier: "local",
      provider_id: "local",
      provider_label: "Local",
      model: "local-tools-model",
      base_url: "http://localhost:8001/v1",
      is_local: true,
      reason: "Local model.",
      priority_order: ["local"],
      candidates_considered: ["local"],
    },
    providers: [
      {
        id: "local",
        label: "Local",
        configured: true,
        set_at: null,
        is_local: true,
        is_custom: false,
        base_url: "http://localhost:8001/v1",
        models: [
          {
            id: "local-tools-model",
            full_id: "local:local-tools-model",
            name: "Local model",
            description: "Local",
            is_default: true,
          },
        ],
      },
    ],
  })),
  updateModelPreferences: vi.fn(async () => ({
    selection: "auto",
    priority_order: ["local"],
    active: {
      mode: "auto",
      tier: "local",
      provider_id: "local",
      provider_label: "Local",
      model: "local-tools-model",
      base_url: "http://localhost:8001/v1",
      is_local: true,
      reason: "Local model.",
      priority_order: ["local"],
      candidates_considered: ["local"],
    },
    providers: [
      {
        id: "local",
        label: "Local",
        configured: true,
        set_at: null,
        is_local: true,
        is_custom: false,
        base_url: "http://localhost:8001/v1",
        models: [
          {
            id: "local-tools-model",
            full_id: "local:local-tools-model",
            name: "Local model",
            description: "Local",
            is_default: true,
          },
        ],
      },
    ],
  })),
  saveProviderKey: vi.fn(async () => ({ provider_id: "local", configured: true, set_at: null })),
  deleteProviderKey: vi.fn(async () => ({ provider_id: "local", configured: false, set_at: null })),
  healthMcp: vi.fn(async () => ({ reachable: true })),
  healthLlm: vi.fn(async () => ({ healthy: true, message: "LLM backend is reachable." })),
  addStep: vi.fn(async () => ({ ok: true, result: "created" })),
  addOutcome: vi.fn(async () => ({ ok: true, result: "created" })),
  createJob: vi.fn(async () => ({ ok: true, result: { id: "JOB-NEW" } })),
  updateJob: vi.fn(async () => ({ ok: true })),
  deleteJob: vi.fn(async () => ({ ok: true })),
  updateStep: vi.fn(async () => ({ ok: true })),
  deleteStep: vi.fn(async () => ({ ok: true })),
  updateOutcome: vi.fn(async () => ({ ok: true })),
  deleteOutcome: vi.fn(async () => ({ ok: true })),
  fetchMemory: vi.fn(async () => []),
  fetchSignals: vi.fn<
    (mcpUrl?: string, options?: { limit?: number }) => Promise<unknown[]>
  >(async () => [
    {
      id: "sig-1",
      kind: "job_added",
      title: 'Job added: "Propagate secrets"',
      subject_kind: "job",
      subject_id: "JOB-402",
      severity: "info",
      created_at: "2026-10-22T10:00:00+00:00",
      suppressed: false,
      fingerprint: "fp-1",
    },
  ]),
  fetchUnreadSignalCount: vi.fn<(mcpUrl?: string) => Promise<number>>(async () => 1),
  fetchSignalInbox: vi.fn(async (mcpUrl: string, options?: { limit?: number }) => {
    const [signals, unreadCount] = await Promise.all([
      mockedApi.fetchSignals(mcpUrl, options),
      mockedApi.fetchUnreadSignalCount(mcpUrl),
    ]);
    return { signals, unreadCount };
  }),
  markSignalRead: vi.fn(async () => ({ id: "sig-1" })),
  dismissSignal: vi.fn(async () => ({ id: "sig-1" })),
  fetchConnectorCatalog: vi.fn(async () => []),
  fetchConnectors: vi.fn(async () => []),
  // The probe breaker (#536) asks this to tell a flaky network from a refusal.
  isTransportFailure: () => false,
  asStudioError: (error: unknown) => {
    // Mirror the real helper: a StudioApiError carries the sidecar's whole
    // error body, so a structured failure survives the mock.
    const structured = (error as { error?: unknown } | null)?.error;
    if (structured && typeof structured === "object") {
      return structured;
    }
    return {
      code: "internal",
      message: error instanceof Error ? error.message : "Something went wrong.",
      retryable: false,
    };
  },
  fetchChangelog: vi.fn(async () => ({ releases: [] })),
  fetchLatestBriefing: vi.fn(async () => null),
  fetchLatestConversation: vi.fn(async () => ({ conversation: null, turns: [] })),
  fetchActiveConversationId: vi.fn(async () => null),
  setActiveConversationId: vi.fn(async () => undefined),
  fetchConversationTree: vi.fn(async () => ({ conversation: null, messages: [], head_id: null })),
  listConversations: vi.fn(async () => []),
  createConversation: vi.fn(async () => ({
    id: "c-new",
    title: "",
    created_at: "2026-10-22T10:00:00+00:00",
    updated_at: "2026-10-22T10:00:00+00:00",
  })),
  addObservation: vi.fn(),
  updateObservation: vi.fn(),
  deleteObservation: vi.fn(async () => ({ ok: true })),
  clearMemory: vi.fn(async () => ({ ok: true })),
  cancelChatStream: vi.fn(async () => undefined),
  streamChat: vi.fn(
    async (
      _request: unknown,
      onEvent: (event: { event: string; data: Record<string, unknown> }) => void,
    ) => {
      onEvent({ event: "status", data: { phase: "model" } });
      onEvent({ event: "delta", data: { text: "Start with the **job**." } });
      onEvent({ event: "message", data: { content: "Start with the **job**." } });
    },
  ),
  };
  return mockedApi;
});

const BRIEF = {
  product_name: "Ambient",
  target_user: "Platform engineers",
  job_statement: "Get a service from commit to production",
  core_problem: "A missed config key costs hours",
  job_id: "JOB-402",
};

const SIDECAR_CONFIG = {
  base_url: "http://localhost:8001/v1",
  api_key: "local",
  model_name: "local-tools-model",
  mcp_url: "http://localhost:8000/mcp",
};

const DEFAULT_CANVAS = {
  jobs: [{ id: "JOB-402", name: "Propagate secrets" }],
  steps: [],
  outcomes: [
    {
      id: "O-1",
      job_id: "JOB-402",
      statement: "Minimize the time it takes to propagate secrets",
      importance: 9.2,
      satisfaction: 3.1,
      opportunity_score: 15.3,
    },
  ],
  source: "local" as const,
};

const EMPTY_CANVAS = {
  jobs: [],
  steps: [],
  outcomes: [],
  source: "local" as const,
};

beforeEach(() => {
  for (const key of [
    "studio.brief",
    "studio.settings",
    "studio.canvas",
    "studio.displayName",
    "studio.setupDismissed",
    "studio.setupDraft",
    "studio.setupStep",
    "studio.intro",
    "studio.onboarding",
    "studio.guidedTour.v1",
    "studio.layout.leftDrawerOpen",
  ]) {
    window.localStorage.removeItem(key);
  }
  // Shell tests are not about onboarding: keep the tour out of their way.
  window.localStorage.setItem("studio.flags.firstRunWizard", "off");
  window.localStorage.setItem("studio.flags.guidedTour", "off");
  window.localStorage.setItem("studio.layout.leftDrawerOpen", "true");
  // The old five-field panel is the subject of its own suite below.
  window.localStorage.setItem("studio.flags.firstRunIntro", "off");
  window.localStorage.setItem("studio.brief", JSON.stringify(BRIEF));
  // Reset before the default, so a `*Once` answer left over from a test that
  // did not consume it cannot leak into this one.
  vi.mocked(fetchCanvas).mockReset();
  vi.mocked(fetchCanvas).mockResolvedValue(DEFAULT_CANVAS);
  vi.mocked(fetchConfig).mockReset();
  vi.mocked(fetchConfig).mockResolvedValue(SIDECAR_CONFIG);
  vi.mocked(healthLlm).mockReset();
  vi.mocked(healthLlm).mockResolvedValue({
    healthy: true,
    message: "LLM backend is reachable.",
  });
  vi.mocked(listConversations).mockReset();
  vi.mocked(listConversations).mockResolvedValue([]);
});

describe("studio shell", () => {
  it("opens as a conversation with an invitation and suggestion pills", async () => {
    vi.mocked(fetchCanvas).mockResolvedValue(EMPTY_CANVAS);
    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Find what's worth building." }),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /message the studio/i })).toBeInTheDocument();
    // The first run offers a situation the person recognises, not our nouns.
    expect(
      await screen.findByRole("button", { name: /sort through customer notes/i }),
    ).toBeInTheDocument();
    // The classic UI is secondary: no workspace surface until you ask for one.
    expect(screen.queryByRole("heading", { name: /where to focus/i })).toBeNull();
  });

  it("sends the runtime prompt when a contextual starter card is selected", async () => {
    vi.mocked(fetchCanvas).mockResolvedValue(EMPTY_CANVAS);
    render(<App />);

    const start = await screen.findByRole("button", {
      name: /sort through customer notes/i,
    });
    await act(async () => {
      fireEvent.click(start);
    });

    const { streamChat } = await import("./api/studioApi");
    await waitFor(() => {
      expect(streamChat).toHaveBeenCalledWith(
        expect.objectContaining({
          messages: [
            expect.objectContaining({
              content:
                "I have notes from customer calls. Read what I paste, pull out what people are trying to accomplish and where they get stuck, and point out what we still need to verify.",
            }),
          ],
        }),
        expect.any(Function),
        expect.any(AbortSignal),
      );
    });
  });

  it("opens a workspace view beside the conversation and keeps the composer", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /^where to focus, \d/i }));

    expect(
      await screen.findByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();
    // Docking side-by-side keeps the conversation and composer on screen.
    fireEvent.click(screen.getByRole("button", { name: /open side-by-side/i }));
    expect(screen.getByRole("textbox", { name: /message the studio/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /close workspace view/i }));

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: /where to focus/i })).toBeNull();
    });
    expect(screen.getByRole("textbox", { name: /message the studio/i })).toBeInTheDocument();
  });

  it("keeps the transcript on screen while a view is open", async () => {
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "Where do I start?" } });
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    await screen.findByText("Where do I start?");

    fireEvent.click(screen.getByRole("button", { name: /^where to focus, \d/i }));

    expect(
      await screen.findByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /open side-by-side/i }));
    // Docking side-by-side keeps what the user was reading on screen.
    expect(screen.getByText("Where do I start?")).toBeInTheDocument();
    expect(screen.getByText("job")).toBeInTheDocument();
  });

  it("adjusts outcome scores by hand from the landscape", async () => {
    const { updateOutcome } = await import("./api/studioApi");
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /^where to focus, \d/i }));
    fireEvent.click(await screen.findByRole("button", { name: /adjust scores/i }));
    // The panel saves only a change: nudge an assumption before pressing Save.
    fireEvent.change(screen.getByLabelText("Importance"), { target: { value: "9.5" } });
    fireEvent.click(screen.getByRole("button", { name: /save scores/i }));

    await waitFor(() => {
      expect(updateOutcome).toHaveBeenCalledWith(
        "O-1",
        expect.objectContaining({ importance: expect.any(Number), satisfaction: expect.any(Number) }),
      );
    });
  });

  it("streams an answer into the transcript after sending a message", async () => {
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "Where do I start?" } });
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));

    expect(await screen.findByText("Where do I start?")).toBeInTheDocument();
    expect(await screen.findByText("job")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /copy reply/i })).toBeInTheDocument();
    // The invitation gives way to the transcript; the starters stay in the
    // composer, where they remain reachable for the rest of the thread.
    expect(screen.queryByRole("heading", { name: "Find what's worth building." })).not.toBeInTheDocument();
  });

  it("returns home from the wordmark by starting a new thread", async () => {
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "Where do I start?" } });
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    await screen.findByText("Where do I start?");

    fireEvent.click(screen.getByRole("button", { name: /^where to focus, \d/i }));
    expect(
      await screen.findByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /go to home/i }));

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: /where to focus/i })).toBeNull();
    });
    expect(screen.queryByText("Where do I start?")).toBeNull();
    expect(
      await screen.findByRole("heading", { name: "Find what's worth building." }),
    ).toBeInTheDocument();

    fireEvent.click(await screen.findByRole("button", { name: /undo/i }));
    await waitFor(() => {
      expect(screen.getByText("Where do I start?")).toBeInTheDocument();
    });
  });

  it("runs a slash command as a conversation when a model is live", async () => {
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "/" } });

    expect(await screen.findByRole("listbox", { name: /commands/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: /add what you heard/i }));

    // Capture is a sentence, not a form: the request lands in the transcript.
    expect(
      await screen.findByText(/I want to capture an outcome I heard from a customer/i),
    ).toBeInTheDocument();
  });

  it("answers a slash command with a transcript notice", async () => {
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "/help" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(await screen.findByText(/handled here/i, { selector: "p" })).toBeInTheDocument();
  });

  it("carries a browser-only first visit without apologising for what it never needed", async () => {
    // #309. No sidecar, no model: the studio answers from the device and says
    // nothing about what is missing until the person asks or something breaks.
    const { fetchConfig } = await import("./api/studioApi");
    vi.mocked(fetchCanvas).mockResolvedValue(EMPTY_CANVAS);
    vi.mocked(fetchConfig).mockRejectedValueOnce(new Error("no sidecar"));
    vi.mocked(healthLlm).mockResolvedValueOnce({ healthy: false, message: "offline" });
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    expect(
      await screen.findByRole("button", { name: /sort through customer notes/i }),
    ).toBeInTheDocument();

    fireEvent.change(composer, { target: { value: "Where do I start?" } });
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    expect(await screen.findByText(/Start with the/)).toBeInTheDocument();

    expect(screen.queryByText(/working by hand/i)).toBeNull();
    expect(screen.queryByText(/sidecar isn.t running/i)).toBeNull();
  });

  it.each(["dark", "light"])(
    "opens a browser-only first run with no banner in the %s theme",
    async (theme) => {
      // #309's acceptance test: the initial DOM carries no apology. Nobody has asked
      // for the sidecar or the model yet, so nothing may be reported as broken — not in
      // the theme the studio opens in, and not in the other one either.
      window.localStorage.setItem(
        "studio.settings",
        JSON.stringify({ base_url: "", api_key: "", model_name: "", mcp_url: "", theme }),
      );
      const { fetchConfig, healthLlm } = await import("./api/studioApi");
      vi.mocked(fetchConfig).mockRejectedValueOnce(new Error("no sidecar"));
      vi.mocked(healthLlm).mockRejectedValueOnce(new Error("no sidecar"));

      render(<App />);

      expect(document.querySelectorAll(".banner")).toHaveLength(0);
      await screen.findByRole("textbox", { name: /message the studio/i });
      expect(document.querySelectorAll(".banner")).toHaveLength(0);
    },
  );

  it("is still quiet after the deferred probe and the health poll have run", async () => {
    // The probes are deferred, not cancelled: two seconds after the paint the studio
    // measures what it can reach, and on a widening cadence after that. On a hosted page
    // with no sidecar every one of those measurements is a refusal, and none of them is
    // a strip across the top of the window.
    vi.mocked(fetchConfig).mockRejectedValue(new Error("no sidecar"));
    vi.mocked(healthLlm).mockRejectedValue(new Error("no sidecar"));
    vi.useFakeTimers();
    try {
      render(<App />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(90_000);
      });

      expect(document.querySelectorAll(".banner")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays quiet when a sidecar it had been reaching stops answering", async () => {
    // #511: the assistant answers from the built-in fallback when the sidecar is
    // unreachable, so a sidecar that goes away is no longer an outage to name.
    // The reply carries the "Built-in assistant" tag instead of a banner.
    vi.useFakeTimers();
    try {
      render(<App />);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_000);
      });
      expect(document.querySelectorAll(".banner")).toHaveLength(0);

      vi.mocked(fetchConfig).mockRejectedValue(new Error("the sidecar went away"));
      // The next probe lands within one base cadence ±20%, so advance past the
      // longest wait the jitter can produce, not the nominal thirty seconds.
      await act(async () => {
        await vi.advanceTimersByTimeAsync(PROBE_BASE_MS * (1 + PROBE_JITTER) + 5_000);
      });

      expect(document.querySelectorAll(".banner")).toHaveLength(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops a running stream on Escape before closing the workspace", async () => {
    const { streamChat } = await import("./api/studioApi");
    vi.mocked(streamChat).mockImplementationOnce(
      (_request, _onEvent, signal) =>
        new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "Where do I start?" } });
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    await screen.findByRole("button", { name: /stop generating/i });

    fireEvent.click(screen.getByRole("button", { name: /^where to focus, \d/i }));
    expect(
      await screen.findByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /open side-by-side/i }));

    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /stop generating/i })).toBeNull();
    });
    expect(screen.getByRole("heading", { name: /where to focus/i })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: /where to focus/i })).toBeNull();
    });
  });

  it("closes the setup conversation when starting a new thread", async () => {
    window.localStorage.removeItem("studio.brief");
    render(<App />);

    fireEvent.click(
      await screen.findByRole("button", { name: /start with you and your team/i }),
    );
    expect(
      await screen.findByText("What are you building?", { selector: "strong" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /start a new thread/i }));

    await waitFor(() => {
      expect(screen.queryByText("What are you building?", { selector: "strong" })).toBeNull();
    });
    expect(
      screen.getByRole("heading", { name: "Find what's worth building." }),
    ).toBeInTheDocument();
  });

  it("starts a new thread from the drawer", async () => {
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "Where do I start?" } });
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    await screen.findByText("Where do I start?");

    fireEvent.click(screen.getByRole("button", { name: /start a new thread/i }));

    await waitFor(() => {
      expect(screen.queryByText("Where do I start?")).toBeNull();
    });
  });
});

describe("first-run tour", () => {
  function prepareFreshRun() {
    window.localStorage.removeItem("studio.brief");
    window.localStorage.removeItem("studio.onboarding");
    window.localStorage.setItem("studio.flags.firstRunWizard", "on");
  }

  it("does not put a tour in front of a first-time user", async () => {
    prepareFreshRun();
    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Find what's worth building." }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
    // No interview behind it either: the stage is the first thing that asks.
    expect(screen.queryByText("What are you building?", { selector: "strong" })).toBeNull();
    expect(screen.getByRole("textbox", { name: /message the studio/i })).toBeInTheDocument();
  });

  it("opens the tour from the LeftDrawer Studio menu", async () => {
    prepareFreshRun();
    render(<App />);

    fireEvent.pointerDown(await screen.findByRole("button", { name: /^Studio menu/ }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show me around" }));

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByRole("heading", { level: 2 })).toHaveTextContent(
      "Start with one quote.",
    );
  });

  it("starts the boss-priority conversation from the tour", async () => {
    prepareFreshRun();
    render(<App />);

    fireEvent.pointerDown(await screen.findByRole("button", { name: /^Studio menu/ }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show me around" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: /My boss handed me a priority/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));

    expect(await screen.findByText("Two numbers, one score.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Start with my own" }));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(
      await screen.findByText(/My boss handed me a priority\. Help me turn it/),
    ).toBeInTheDocument();
  });

  it("starts the find-opportunity conversation from the tour", async () => {
    prepareFreshRun();
    render(<App />);

    fireEvent.pointerDown(await screen.findByRole("button", { name: /^Studio menu/ }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Show me around" }));
    fireEvent.click(await screen.findByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: /Help me find the next one/ }));
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    await screen.findByText("Two numbers, one score.");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    fireEvent.click(screen.getByRole("button", { name: "Start with my own" }));

    expect(
      await screen.findByText(/I need to find the next opportunity worth chasing/),
    ).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("guided tour entry", () => {
  it("stays quiet on a fresh visit and opens only from the Studio menu, closing on Escape", async () => {
    window.localStorage.removeItem("studio.guidedTour.v1");
    window.localStorage.setItem("studio.flags.guidedTour", "on");

    render(<App />);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1000));
    });
    expect(document.querySelector(".driver-overlay")).toBeNull();
    expect(document.querySelector(".driver-popover")).toBeNull();

    fireEvent.pointerDown(await screen.findByRole("button", { name: /^Studio menu/ }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Quick tour" }));

    await waitFor(() => {
      expect(document.querySelector(".driver-popover")).toBeInTheDocument();
    });

    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => {
      expect(document.querySelector(".driver-popover")).toBeNull();
    });
    expect(window.localStorage.getItem("studio.guidedTour.v1")).toBe("dismissed");
  });
});

describe("first run", () => {
  it("opens the context conversation from the stage and creates the job when accepted", async () => {
    window.localStorage.removeItem("studio.brief");
    const { createJob } = await import("./api/studioApi");
    render(<App />);

    // The stage first; the interview is an answer, not a gate.
    fireEvent.click(
      await screen.findByRole("button", { name: /start with you and your team/i }),
    );
    expect(
      await screen.findByText("What are you building?", { selector: "strong" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /explore on my own/i })).toBeInTheDocument();

    const composer = screen.getByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "Ambient" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(
      await screen.findByText("Who feels the problem most?", { selector: "strong" }),
    ).toBeInTheDocument();
    fireEvent.change(composer, { target: { value: "Platform engineers" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(
      await screen.findByText("What job are they trying to get done?", { selector: "strong" }),
    ).toBeInTheDocument();
    fireEvent.change(composer, { target: { value: "Get a service from commit to production" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(
      await screen.findByText("Where does it hurt most?", { selector: "strong" }),
    ).toBeInTheDocument();
    fireEvent.change(composer, { target: { value: "A missed config key costs hours" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(
      await screen.findByText("What is your vision for this domain?", { selector: "strong" }),
    ).toBeInTheDocument();
    fireEvent.change(composer, { target: { value: "Zero downtime deploys" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    expect(
      await screen.findByText(/Here is what I will hold/i, { selector: "p" }),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /looks right/i }));

    await waitFor(() => {
      expect(createJob).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Get a service from commit to production" }),
      );
    });
    expect(await screen.findByText(/^Ambient$/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /explore on my own/i })).toBeNull();
  });

  it("does not open the context interview by itself", async () => {
    window.localStorage.removeItem("studio.brief");
    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Find what's worth building." }),
    ).toBeInTheDocument();
    expect(screen.queryByText("What are you building?", { selector: "strong" })).toBeNull();
    expect(window.localStorage.getItem("studio.setupDismissed")).toBeNull();
  });

  it("asks for context once the studio has answered something", async () => {
    window.localStorage.removeItem("studio.brief");
    render(<App />);

    expect(
      await screen.findByRole("heading", { name: "Find what's worth building." }),
    ).toBeInTheDocument();
    // Nothing to correct before the first exchange.
    expect(screen.queryByText(/I don't know your product yet/)).toBeNull();

    const composer = screen.getByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "Where do I start?" } });
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));

    expect(
      await screen.findByText(/I don't know your product yet/),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /add context/i }));

    expect(
      await screen.findByText("What are you building?", { selector: "strong" }),
    ).toBeInTheDocument();
  });

  it("lets a workspace surface take over from the setup conversation", async () => {
    window.localStorage.removeItem("studio.brief");
    render(<App />);

    fireEvent.click(
      await screen.findByRole("button", { name: /start with you and your team/i }),
    );
    expect(
      await screen.findByText("What are you building?", { selector: "strong" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /^where to focus, \d/i }));
    expect(
      await screen.findByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /back to conversation/i }));

    // Closing the surface returns to the home stage, not back into setup.
    expect(
      await screen.findByRole("heading", { name: "Find what's worth building." }),
    ).toBeInTheDocument();
    expect(screen.queryByText("What are you building?", { selector: "strong" })).toBeNull();
  });

  it("introduces itself in the person's own words and keeps the brief", async () => {
    window.localStorage.removeItem("studio.brief");
    window.localStorage.setItem("studio.flags.firstRunIntro", "on");
    render(<App />);

    fireEvent.click(
      await screen.findByRole("button", { name: /start with you and your team/i }),
    );
    expect(
      await screen.findByText("What are you working on, and what's your part in it?", {
        selector: "strong",
      }),
    ).toBeInTheDocument();

    const replies = [
      "I'm the PM for the deploy tool; the team is four engineers and a designer.",
      "The on-call platform engineer at 2am",
      "Ship a service without hand-copying config",
      "A missed key costs a deploy day",
      "Nine onboarding calls, a very angry ticket, and a Slack thread",
    ];
    const composer = screen.getByRole("textbox", { name: /message the studio/i });
    for (const reply of replies) {
      fireEvent.change(composer, { target: { value: reply } });
      fireEvent.keyDown(composer, { key: "Enter" });
    }

    expect(
      await screen.findByRole("heading", { name: "Does this look like you?" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Looks like me" }));

    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem("studio.brief") ?? "null");
      expect(saved).toMatchObject({
        role: replies[0],
        team: "four engineers and a designer",
        target_user: replies[1],
        job_statement: replies[2],
        core_problem: replies[3],
        evidence_at_hand: [
          "Nine onboarding calls",
          "a very angry ticket",
          "a Slack thread",
        ],
      });
    });
    expect(await screen.findByRole("button", { name: "Edit context" })).toBeInTheDocument();
  });

  it("edits an existing context as a conversation", async () => {
    const { updateJob } = await import("./api/studioApi");
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /edit context/i }));

    expect(
      await screen.findByText(/Here is what I will hold/i, { selector: "p" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /change product/i }));
    const composer = screen.getByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "Ambient Two" } });
    fireEvent.keyDown(composer, { key: "Enter" });

    fireEvent.click(await screen.findByRole("button", { name: /save context/i }));

    await waitFor(() => {
      expect(updateJob).toHaveBeenCalledWith(
        "JOB-402",
        expect.objectContaining({ name: "Get a service from commit to production" }),
      );
    });
  });
});

describe("boot failure", () => {
  it("shows the failure page, not the conversation, when the database is damaged", async () => {
    vi.mocked(fetchConfig).mockRejectedValueOnce(
      Object.assign(new Error("Your database failed its integrity check."), {
        error: {
          code: "store_corrupt",
          message:
            "Your database failed its integrity check: /home/me/.odi.db. " +
            "Last backup: 06:14 local (odi-20260102T061400Z.db).",
          detail: "database disk image is malformed",
          suggestion: "Restore odi-20260102T061400Z.db over odi.db, then restart.",
          retryable: false,
        },
      }),
    );

    render(<App />);

    expect(
      await screen.findByRole("heading", {
        name: "Your database failed its integrity check.",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Last backup: 06:14 local");
    expect(screen.getByRole("button", { name: "Recheck the database" })).toBeInTheDocument();
    // The conversation is not offered: there is nothing to show from a store
    // that failed its check.
    expect(screen.queryByRole("textbox", { name: /message the studio/i })).toBeNull();
  });
});

async function openStudioMenu() {
  const trigger = await screen.findByRole("button", { name: /studio menu/i });
  trigger.focus();
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  const menu = await screen.findByRole("menu");
  return { trigger, menu };
}

async function openChangelogFromMenu() {
  const { trigger, menu } = await openStudioMenu();
  fireEvent.click(within(menu).getByRole("menuitem", { name: /what's new/i }));
  return trigger;
}

describe("global command palette (#1181)", () => {
  it("opens the one palette with Meta+K from the home stage", async () => {
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    (document.activeElement as HTMLElement | null)?.blur();
    expect(composer).not.toHaveFocus();

    fireEvent.keyDown(window, { key: "k", metaKey: true });

    expect(
      await screen.findByRole("combobox", { name: /search commands, views, and conversations/i }),
    ).toBeInTheDocument();
    expect(composer).not.toHaveFocus();
  });

  it("leaves the palette closed while a modal owns the screen", async () => {
    render(<App />);

    await screen.findByRole("textbox", { name: /message the studio/i });
    await openChangelogFromMenu();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "k", metaKey: true });

    expect(
      screen.queryByRole("combobox", { name: /search commands, views, and conversations/i }),
    ).toBeNull();
  });

  it("filters, invokes with the keyboard, and keeps the composer draft", async () => {
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    composer.focus();
    fireEvent.change(composer, { target: { value: "half-written thought" } });

    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const input = await screen.findByRole("combobox", {
      name: /search commands, views, and conversations/i,
    });

    fireEvent.change(input, { target: { value: "dashboard" } });
    expect(screen.getByRole("option", { name: /dashboard/i })).toBeInTheDocument();

    fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(
        screen.queryByRole("combobox", { name: /search commands, views, and conversations/i }),
      ).toBeNull(),
    );
    expect(composer).toHaveValue("half-written thought");
  });

  it("shows command destinations disabled when the stage is not mounted", async () => {
    render(<App />);

    const { menu } = await openStudioMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /customize connectors/i }));
    fireEvent.keyDown(window, { key: "k", metaKey: true });

    const input = await screen.findByRole("combobox", {
      name: /search commands, views, and conversations/i,
    });
    fireEvent.change(input, { target: { value: "new conversation" } });

    expect(screen.getByRole("option", { name: /new conversation/i })).toBeDisabled();
  });

  it("lists the recent threads and opens the one chosen (#736)", async () => {
    vi.mocked(listConversations).mockResolvedValue([
      {
        id: "c-1",
        title: "Propagate secrets",
        turn_count: 2,
        created_at: "2026-10-22T10:00:00+00:00",
        updated_at: "2026-10-22T10:00:00+00:00",
      },
    ]);
    render(<App />);

    await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.keyDown(window, { key: "k", metaKey: true });

    const option = await screen.findByRole("option", { name: /propagate secrets/i });
    await act(async () => {
      fireEvent.click(option);
    });

    await waitFor(() => expect(fetchConversationTree).toHaveBeenCalledWith("c-1"));
  });

  it("leaves Enter to an input method while it composes (#736)", async () => {
    render(<App />);

    await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const input = await screen.findByRole("combobox", {
      name: /search commands, views, and conversations/i,
    });

    // `fireEvent` does not carry `isComposing`, so dispatch the native event a
    // browser sends while an input method is choosing a candidate. Enter then
    // accepts the candidate instead of running the highlighted row.
    fireEvent(input, new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }));
    expect(
      screen.getByRole("combobox", { name: /search commands, views, and conversations/i }),
    ).toBeInTheDocument();

    // WebKit can commit a candidate with `isComposing` unset and keyCode 229.
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 });
    expect(
      screen.getByRole("combobox", { name: /search commands, views, and conversations/i }),
    ).toBeInTheDocument();
  });

  it("keeps the current thread where it is when chosen (#736)", async () => {
    vi.mocked(listConversations).mockResolvedValue([
      {
        id: "c-1",
        title: "Propagate secrets",
        turn_count: 2,
        created_at: "2026-10-22T10:00:00+00:00",
        updated_at: "2026-10-22T10:00:00+00:00",
      },
    ]);
    render(<App />);

    await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const first = await screen.findByRole("option", { name: /propagate secrets/i });
    await act(async () => {
      fireEvent.click(first);
    });
    await waitFor(() => expect(fetchConversationTree).toHaveBeenCalledWith("c-1"));

    vi.mocked(fetchConversationTree).mockClear();
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const again = await screen.findByRole("option", { name: /propagate secrets/i });
    await act(async () => {
      fireEvent.click(again);
    });

    await waitFor(() =>
      expect(
        screen.queryByRole("combobox", { name: /search commands, views, and conversations/i }),
      ).toBeNull(),
    );
    expect(fetchConversationTree).not.toHaveBeenCalled();
  });
});

describe("composer shortcuts (#692)", () => {
  it("starts a command from outside an editable field with /", async () => {
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    expect(composer).toHaveValue("");
    (document.activeElement as HTMLElement | null)?.blur();

    fireEvent.keyDown(document.body, { key: "/" });

    expect(composer).toHaveValue("/");
    expect(composer).toHaveFocus();
    expect(await screen.findByRole("listbox", { name: /commands/i })).toBeInTheDocument();
  });

  it("lets / be a character inside a field", async () => {
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    composer.focus();

    fireEvent.keyDown(composer, { key: "/" });

    expect(composer).toHaveValue("");
    expect(composer).toHaveFocus();
    expect(screen.queryByRole("listbox", { name: /commands/i })).toBeNull();
  });

  it("takes the shell out of reach while the changelog is open, and gives it back", async () => {
    render(<App />);

    await openChangelogFromMenu();
    const dialog = await screen.findByRole("dialog");

    // The shared Dialog is modal: it announces itself as such, which is what
    // the shell's `dialogOpen` gate reads to keep its shortcuts out of reach.
    expect(dialog).toHaveAttribute("aria-modal", "true");
    // It portals to the document root, so it stays reachable while the page
    // behind it is hidden.
    expect(document.querySelector(".studio-app")?.contains(dialog)).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("returns focus to the Studio menu trigger after the changelog closes", async () => {
    render(<App />);

    const opener = await openChangelogFromMenu();
    await screen.findByRole("dialog");

    fireEvent.click(screen.getByRole("button", { name: "Done" }));

    await waitFor(() => expect(opener).toHaveFocus());
  });

  it("closes the changelog on Escape without stopping the reply behind it", async () => {
    const { streamChat } = await import("./api/studioApi");
    vi.mocked(streamChat).mockImplementationOnce(
      (_request, _onEvent, signal) =>
        new Promise<void>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            const error = new Error("aborted");
            error.name = "AbortError";
            reject(error);
          });
        }),
    );
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "Where do I start?" } });
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    await screen.findByRole("button", { name: /stop generating/i });

    await openChangelogFromMenu();
    await screen.findByRole("dialog");

    // One Escape closes the changelog; the reply keeps streaming. The Escape is
    // dispatched on the document, which is where the shared Dialog listens for
    // it, before it bubbles on to the shell's window handler.
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: /stop generating/i })).toBeInTheDocument();

    // A second Escape, with nothing open, stops it.
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: /stop generating/i })).toBeNull();
    });
  });

  it("gives Escape somewhere to go when nothing else is open", async () => {
    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    (document.activeElement as HTMLElement | null)?.blur();
    expect(composer).not.toHaveFocus();

    fireEvent.keyDown(window, { key: "Escape" });

    expect(composer).toHaveFocus();
  });

  it("closes an open lens on Escape without also moving the caret", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: "Show details panel" }));
    const rightDrawer = await waitFor(() => {
      const el = document.getElementById("studio-right-drawer");
      if (!el) throw new Error("right drawer not mounted");
      return el;
    });
    fireEvent.click(within(rightDrawer).getByRole("button", { name: /where to focus/i }));
    expect(
      await screen.findByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();
    const composer = screen.getByRole("textbox", { name: /message the studio/i });
    const close = screen.getByRole("button", { name: /close workspace view/i });
    close.focus();

    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: /where to focus/i })).toBeNull();
    });
    expect(composer).not.toHaveFocus();
  });
});

describe("the peek drawer", () => {
  async function openLandscape() {
    // The restored session can carry a focused outcome, which the landscape
    // opens already selected; start from nothing so the click selects it.
    window.localStorage.removeItem("studio.session");
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: /^where to focus, \d/i }));
    await screen.findByText(/Opportunity Landscape/);
  }

  it("opens the detail over the canvas when an outcome is selected", async () => {
    await openLandscape();

    fireEvent.click(screen.getByRole("button", { name: /O-1, Minimize the time/ }));

    const drawer = await screen.findByRole("region", { name: /Peek detail/i });
    // The drawer takes focus when it opens, so Escape and its close control act
    // on it rather than on the composer behind it.
    expect(drawer).toHaveFocus();
    // It overlays the lens: the grid underneath keeps its width.
    expect(document.getElementById("studio-workspace-stage")).not.toBeNull();
  });

  it("closes on the first Escape and leaves the lens open", async () => {
    await openLandscape();
    fireEvent.click(screen.getByRole("button", { name: /O-1, Minimize the time/ }));
    await screen.findByRole("region", { name: /Peek detail/i });

    fireEvent.keyDown(window, { key: "Escape" });

    await waitFor(() =>
      expect(screen.queryByRole("region", { name: /Peek detail/i })).toBeNull(),
    );
    // Only the drawer closed: the first Escape belongs to it, not to the lens.
    expect(document.getElementById("studio-workspace-stage")).not.toBeNull();
  });
});

describe("the bar's new thread can be undone (#319)", () => {
  async function withAThread() {
    window.localStorage.removeItem("studio.brief");
    render(<App />);
    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "Where do I start?" } });
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    await screen.findByText("Where do I start?");
  }

  it("clears the transcript from the bar and offers the same thread back", async () => {
    await withAThread();

    fireEvent.click(screen.getByRole("button", { name: /start a new thread/i }));

    await waitFor(() => {
      expect(screen.queryByText("Where do I start?")).toBeNull();
    });
    fireEvent.click(await screen.findByRole("button", { name: /undo/i }));

    await waitFor(() => {
      expect(screen.getByText("Where do I start?")).toBeInTheDocument();
    });
  });
});

describe("the window title follows the work (#695 D18)", () => {
  it("is the product and maker at home", async () => {
    vi.mocked(fetchUnreadSignalCount).mockResolvedValue(0);
    render(<App />);

    await screen.findByRole("textbox", { name: /message the studio/i });
    await waitFor(() => {
      expect(document.title).toBe("The Living Studio | Agentic ODI");
    });
  });

  it("prefixes the unread count when signals are waiting", async () => {
    vi.mocked(fetchUnreadSignalCount).mockResolvedValue(3);
    render(<App />);

    // The probe reports signals on boot; the title leads with the count.
    await waitFor(() => {
      expect(document.title).toMatch(/^\(\d+\) The Living Studio \| Agentic ODI$/);
    });
  });
});

describe("the boot restore (#695 D17)", () => {
  it("does not let a late restore replace a turn the person already started", async () => {
    let answerLatest: (value: unknown) => void = () => {};
    vi.mocked(fetchLatestConversation).mockImplementation(
      () => new Promise((resolve) => { answerLatest = resolve; }) as never,
    );

    render(<App />);

    const composer = await screen.findByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "A question I typed first" } });
    fireEvent.click(screen.getByRole("button", { name: /send message/i }));
    await screen.findByText("A question I typed first");

    // Boot's answer arrives after the person is already writing.
    answerLatest({
      conversation: {
        id: "c-old",
        title: "The thread that was left behind",
        created_at: "2026-10-22T10:00:00+00:00",
        updated_at: "2026-10-22T10:00:00+00:00",
      },
      turns: [],
    });

    // The guard is what stops the tree read, so the old thread can never land
    // on top of the turn the person just sent.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchConversationTree).not.toHaveBeenCalled();
    expect(screen.getByText("A question I typed first")).toBeInTheDocument();
  });
});

describe("a model key that cannot be migrated", () => {
  it("warns on the banner strip and leaves the studio usable", async () => {
    window.localStorage.setItem(
      "studio.settings",
      JSON.stringify({
        base_url: "http://localhost:8001/v1",
        api_key: "sk-legacy-DO-NOT-LOSE",
        model_name: "local-tools-model",
      }),
    );
    vi.mocked(saveModelKey).mockRejectedValueOnce(new Error("The sidecar is unreachable."));

    render(<App />);

    // The key is still on the device, so the failure is a warning: the studio
    // renders and the person can keep working while the sidecar is down.
    expect(await screen.findByText(/could not be moved to the sidecar/i)).toBeInTheDocument();
    expect(screen.getByRole("main")).toBeInTheDocument();
  });
});

describe("three-pane shell drawers", () => {
  it("collapses and expands the left navigation drawer, persists desktop preference, and keeps aria-controls valid", async () => {
    window.localStorage.removeItem("studio.layout.leftDrawerOpen");
    render(<App />);

    // Collapsed desktop is the rail: Home stays put, the navigation body is gone.
    expect(screen.getByRole("button", { name: /go to home/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Start a new thread" })).toBeNull();

    const showNav = await screen.findByRole("button", { name: "Show navigation" });
    expect(showNav).toHaveAttribute("aria-expanded", "false");
    expect(showNav).not.toHaveAttribute("aria-controls");

    fireEvent.click(showNav);
    expect(screen.getByRole("complementary", { name: "Studio navigation" })).toBeInTheDocument();
    expect(window.localStorage.getItem("studio.layout.leftDrawerOpen")).toBe("true");
    expect(screen.getByRole("button", { name: "Start a new thread" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /^What changed:/ })).toBeInTheDocument();

    const hideNav = screen.getByRole("button", { name: "Hide navigation" });
    fireEvent.click(hideNav);

    expect(screen.queryByRole("button", { name: "Start a new thread" })).toBeNull();
    expect(screen.getByRole("button", { name: /go to home/i })).toBeInTheDocument();
    expect(window.localStorage.getItem("studio.layout.leftDrawerOpen")).toBe("false");
    expect(screen.getByRole("button", { name: "Show navigation" })).toHaveFocus();
  });

  it("toggles the right details drawer open into empty state, remembers the last lens, and closes on /home", async () => {
    render(<App />);

    const rightToggle = await screen.findByRole("button", { name: "Show details panel" });
    expect(rightToggle).toHaveAttribute("aria-expanded", "false");
    expect(rightToggle).not.toHaveAttribute("aria-controls");

    fireEvent.click(rightToggle);

    const details = await screen.findByRole("complementary", { name: "Details" });
    expect(details).toHaveAttribute("id", "studio-right-drawer");
    expect(screen.getByRole("button", { name: "Hide details panel" })).toHaveAttribute(
      "aria-controls",
      "studio-right-drawer",
    );

    // /home command must close even the standalone empty Details view.
    const composer = screen.getByRole("textbox", { name: /message the studio/i });
    fireEvent.change(composer, { target: { value: "/home" } });
    fireEvent.keyDown(composer, { key: "Enter" });
    await waitFor(() => {
      expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
    });

    // Reopen Details, choose Where to focus, close, and reopen to confirm memory.
    fireEvent.click(screen.getByRole("button", { name: "Show details panel" }));
    const reopenedDetails = await screen.findByRole("complementary", { name: "Details" });
    fireEvent.click(within(reopenedDetails).getByRole("button", { name: /where to focus/i }));
    expect(
      await screen.findByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Hide details panel" }));
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: /where to focus/i })).toBeNull();
    });

    fireEvent.click(screen.getByRole("button", { name: "Show details panel" }));
    expect(
      await screen.findByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();
  });

  it("toggles drawers and opens panels via keyboard shortcuts", async () => {
    render(<App />);

    // Ctrl+B toggles left drawer
    const hideNav = screen.getByRole("button", { name: "Hide navigation" });
    expect(hideNav).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Hide navigation" })).toBeNull();
    });

    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    expect(await screen.findByRole("button", { name: "Hide navigation" })).toBeInTheDocument();

    // Ctrl+. toggles right drawer
    fireEvent.keyDown(window, { key: ".", ctrlKey: true });
    expect(await screen.findByRole("complementary", { name: "Details" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: ".", ctrlKey: true });
    await waitFor(() => {
      expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull();
    });

    // Ctrl+, opens Settings panel
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    expect(await screen.findByRole("heading", { name: /settings/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /back to conversation/i }));

    // Ctrl+/ opens KeyboardShortcutsModal
    fireEvent.keyDown(window, { key: "/", ctrlKey: true });
    expect(await screen.findByRole("dialog", { name: /keyboard shortcuts/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /done/i }));

    // Ctrl+Shift+\ toggles Focus mode (collapses drawers and restores them)
    // First ensure left drawer is open
    expect(screen.getByRole("button", { name: "Hide navigation" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "\\", ctrlKey: true, shiftKey: true });
    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Hide navigation" })).toBeNull();
    });

    // Second press restores
    fireEvent.keyDown(window, { key: "\\", ctrlKey: true, shiftKey: true });
    expect(await screen.findByRole("button", { name: "Hide navigation" })).toBeInTheDocument();
  });

  it("returns focus to the rail when Ctrl+B closes a focused drawer, and preserves composer focus otherwise", async () => {
    render(<App />);

    const hideNav = await screen.findByRole("button", { name: "Hide navigation" });
    hideNav.focus();
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });

    const showNav = await screen.findByRole("button", { name: "Show navigation" });
    await waitFor(() => expect(showNav).toHaveFocus());

    const composer = screen.getByRole("textbox", { name: /message the studio/i });
    composer.focus();
    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    await screen.findByRole("button", { name: "Hide navigation" });
    expect(composer).toHaveFocus();

    fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Hide navigation" })).toBeNull(),
    );
    expect(composer).toHaveFocus();
  });

  it("keeps the pre-focus snapshot when a drawer opens during focus mode", async () => {
    render(<App />);

    expect(await screen.findByRole("button", { name: "Hide navigation" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "\\", ctrlKey: true, shiftKey: true });
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Hide navigation" })).toBeNull(),
    );

    fireEvent.keyDown(window, { key: ".", ctrlKey: true });
    expect(
      await screen.findByRole("complementary", { name: "Details" }),
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "\\", ctrlKey: true, shiftKey: true });
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Details" })).toBeNull(),
    );
    expect(await screen.findByRole("button", { name: "Hide navigation" })).toBeInTheDocument();
  });

  it("restores an open right-region detail after focus mode", async () => {
    render(<App />);

    fireEvent.click(screen.getByRole("button", { name: "Show details panel" }));
    const details = await screen.findByRole("complementary", { name: "Details" });
    fireEvent.click(within(details).getByRole("button", { name: /where to focus/i }));
    expect(
      await screen.findByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "\\", ctrlKey: true, shiftKey: true });
    await waitFor(() => {
      expect(screen.queryByRole("heading", { name: /where to focus/i })).toBeNull();
    });

    fireEvent.keyDown(window, { key: "\\", ctrlKey: true, shiftKey: true });
    expect(
      await screen.findByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();
  });

  it("updates document.title with active lens label when a panel is open", async () => {
    render(<App />);

    fireEvent.click(await screen.findByRole("button", { name: /^where to focus, \d/i }));
    expect(
      await screen.findByRole("heading", { name: /where to focus/i }),
    ).toBeInTheDocument();

    expect(document.title).toContain("Where to focus");
  });

  it("opens primary workspace views in center stage and supports side-by-side docking", async () => {
    render(<App />);

    const chip = await screen.findByRole("button", { name: /where to focus, 1 opportunity/i });
    fireEvent.click(chip);

    // Opens in center stage, not the right-hand drawer.
    expect(document.getElementById("studio-workspace-stage")).toBeInTheDocument();
    expect(document.getElementById("studio-right-drawer")).toBeNull();
    expect(screen.queryByRole("textbox", { name: /message the studio/i })).toBeNull();

    // Side-by-side moves it to the right drawer and restores the conversation.
    fireEvent.click(screen.getByRole("button", { name: /open side-by-side/i }));
    expect(document.getElementById("studio-workspace-stage")).toBeNull();
    expect(document.getElementById("studio-right-drawer")).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: /message the studio/i })).toBeInTheDocument();

    // Open in center stage promotes it back from the right drawer.
    fireEvent.click(screen.getByRole("button", { name: /open in center stage/i }));
    expect(document.getElementById("studio-workspace-stage")).toBeInTheDocument();
    expect(document.getElementById("studio-right-drawer")).toBeNull();

    // Back to conversation closes center stage.
    fireEvent.click(screen.getByRole("button", { name: /back to conversation/i }));
    expect(document.getElementById("studio-workspace-stage")).toBeNull();
    expect(screen.getByRole("textbox", { name: /message the studio/i })).toBeInTheDocument();
  });

  it("closes right drawer before center stage on Escape when both are open", async () => {
    render(<App />);

    const chip = await screen.findByRole("button", { name: /where to focus, 1 opportunity/i });
    fireEvent.click(chip);
    expect(document.getElementById("studio-workspace-stage")).toBeInTheDocument();

    // Open empty Details panel beside center stage.
    fireEvent.click(screen.getByRole("button", { name: "Show details panel" }));
    expect(document.getElementById("studio-right-drawer")).toBeInTheDocument();

    // First Escape closes only the right drawer.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.getElementById("studio-right-drawer")).toBeNull();
    expect(document.getElementById("studio-workspace-stage")).toBeInTheDocument();

    // Second Escape closes center stage and returns to conversation.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.getElementById("studio-workspace-stage")).toBeNull();
    expect(screen.getByRole("textbox", { name: /message the studio/i })).toBeInTheDocument();
  });

  it("excludes setupOpen from mobile Home active state, matching the drawer", async () => {
    const originalMatchMedia = window.matchMedia;
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: query.includes("1023px"),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }),
    });
    try {
      render(<App />);

      const nav = await screen.findByRole("navigation", { name: "Primary" });
      const homeBtn = within(nav).getByRole("button", { name: "Home" });
      expect(homeBtn).toHaveAttribute("aria-current", "page");

      fireEvent.click(within(nav).getByRole("button", { name: "More" }));
      const drawer = await screen.findByRole("dialog", { name: "Studio navigation" });
      fireEvent.click(within(drawer).getByRole("button", { name: /edit context/i }));

      await waitFor(() => {
        expect(homeBtn).not.toHaveAttribute("aria-current", "page");
      });
      expect(homeBtn).not.toHaveClass("is-active");

      fireEvent.click(homeBtn);
      await waitFor(() => {
        expect(homeBtn).toHaveAttribute("aria-current", "page");
      });
    } finally {
      Object.defineProperty(window, "matchMedia", {
        configurable: true,
        value: originalMatchMedia,
      });
    }
  });

  it("resets PanelBoundary errors when switching from Customize to a stage view", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    customizeMock.throwError = true;
    try {
      render(<App />);

      const { menu } = await openStudioMenu();
      fireEvent.click(within(menu).getByRole("menuitem", { name: /customize connectors/i }));

      expect(await screen.findByRole("alert")).toBeInTheDocument();

      fireEvent.click(screen.getByRole("button", { name: /^records,/i }));

      expect(await screen.findByRole("heading", { name: "Records" })).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      customizeMock.throwError = false;
      errorSpy.mockRestore();
    }
  });
});


