/**
 * The accessibility gate for every surface that ships.
 *
 * Each test renders one surface inside a real `main` landmark and asks axe for
 * WCAG 2.1 A/AA violations. A surface is not "accessible" because it looks
 * finished; it is accessible when this sweep passes.
 */

import { createRef } from "react";

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, it, vi } from "vitest";

import { ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { StudioRuntimeProvider } from "../assistant/StudioRuntime";
import { SettingsProvider } from "../state/settings/SettingsContext";
import { BriefLens } from "../components/brief/BriefLens";
import { CatchUpFeed } from "../components/notifications/CatchUpFeed";
import { BriefingBanner } from "../components/notifications/BriefingBanner";
import { JobMap } from "../components/canvas/JobMap";
import { OpportunityLandscape } from "../components/canvas/OpportunityLandscape";
import { ChatStage } from "../components/chat/ChatStage";
import { Composer } from "../components/chat/Composer";
import { ChangelogModal } from "../components/ChangelogModal";
import { LeftDrawer } from "../components/layout/LeftDrawer";
import { ShellBar } from "../components/layout/ShellBar";
import { SettingsPanel } from "../components/SettingsPanel";
import { WorkspacePanel } from "../components/workspace/WorkspacePanel";
import { SearchBox } from "../components/search/SearchBox";
import { FirstRunWizard } from "../onboarding/FirstRunWizard";
import { OnboardingProvider } from "../onboarding/OnboardingProvider";
import { useOnboarding } from "../onboarding/context";
import { createUpdateService, UpdateProvider } from "../updater";
import type { UpdateTransport } from "../updater/types";
import type { StudioBrief } from "../types";
import { expectAccessible } from "./axe";

const noop = () => {};

const state = vi.hoisted(() => ({
  // Canvas surfaces
  canvasState: { kind: "ready", data: null } as unknown,
  refreshCanvas: vi.fn(),
  addStep: vi.fn(),
  updateStep: vi.fn(),
  deleteStep: vi.fn(),
  updateJob: vi.fn(),
  deleteJob: vi.fn(),
  focusedJobId: null as string | null,
  requestSimulate: vi.fn(),
  theses: [] as unknown[],
  deleteThesis: vi.fn(),
  // Signal inbox
  signals: [] as unknown[],
  signalsError: null,
  unreadSignalCount: 0,
  refreshSignals: vi.fn(),
  markSignalAsRead: vi.fn(),
  dismissSignal: vi.fn(),
  focusSignalSubject: vi.fn(),
  // Settings and connectors
  settings: {
    base_url: "http://localhost:8001/v1",
    api_key: "local",
    model_name: "local-tools-model",
    mcp_url: "http://localhost:8000/mcp",
    display_name: "Ada",
    theme: "dark",
  },
  saveSettings: vi.fn(),
  connectors: [],
  connectorsError: null,
  connectorsLoading: false,
  presets: [],
  presetError: null,
  presetsLoading: false,
  refreshPresets: vi.fn(async () => undefined),
  refreshConnectors: vi.fn(async () => undefined),
  refreshCapabilities: vi.fn(async () => undefined),
  addConnector: vi.fn(async () => ({ ok: true })),
  deleteConnector: vi.fn(async () => ({ ok: true })),
  openCustomize: vi.fn(),
  sidecarReachable: true,
  mcpReachable: true,
  capabilities: [],
  models: [],
  modelsLoading: false,
  modelsMessage: null,
  refreshModels: vi.fn(async () => undefined),
  checkConnections: vi.fn(async () => ({ llmHealthy: true })),
  surveyConnections: vi.fn(async () => ({
    sidecarReachable: true,
    mcpReachable: true,
    llmHealthy: true,
    llmMessage: "ok",
  })),
  recheckConnections: vi.fn(async () => undefined),
  // Chat
  conversationId: null as string | null,
  conversations: [] as unknown[],
  openConversation: vi.fn(async () => undefined),
  refreshConversations: vi.fn(),
  deleteConversation: vi.fn(async () => true),
  renameConversation: vi.fn(async () => true),
  startNewThread: vi.fn(),
  messages: [] as unknown[],
  sendMessage: vi.fn(async () => undefined),
  pushNotice: vi.fn(),
  pushToast: vi.fn(),
  openPanel: vi.fn(),
  closePanel: vi.fn(),
  activePanel: null as string | null,
  customizeOpen: false,
  closeCustomize: vi.fn(),
  clearChat: vi.fn(),
  openSetup: vi.fn(),
  closeSetup: vi.fn(),
  setupOpen: false,
  canvas: null as unknown,
  memory: [] as unknown[],
  segments: [] as unknown[],
  detail: null,
  brief: null as unknown,
  streaming: false,
  thinkingPhase: null as string | null,
  toolActivity: [] as unknown[],
  offlineReplyFor: null as string | null,
  stopStreaming: vi.fn(),
  regenerateFrom: vi.fn(async () => undefined),
  editFrom: vi.fn(async () => undefined),
  switchBranch: vi.fn(),
  respondToApproval: vi.fn(async () => undefined),
  llmHealth: { healthy: true, message: "ok" },
  probeRetry: { state: "closed", retryInMs: 0 },
  connectorSuggestions: [] as string[],
  dismissConnectorSuggestion: vi.fn(),
  // Morning briefing
  briefing: null as unknown,
  dismissedBriefings: [] as string[],
  dismissBriefing: vi.fn(),
  openRecord: vi.fn(),
  // Search (#539)
  searchOpen: false,
  openSearch: vi.fn(),
  closeSearch: vi.fn(),
  focusSubject: vi.fn(),
  focusEvidence: vi.fn(),
  focusObservation: vi.fn(),
}));

// The canvas slice hooks (#1089) read the same mocked studio, so a component
// that migrated to `useCanvasState` sees the canvas its test already sets up.
vi.mock("../state/canvas/CanvasContext", async () => {
  const { useStudio } = await import("../state/StudioContext");
  const useCanvasState = () => {
    const studio = useStudio() as unknown as Record<string, unknown>;
    const canvasState = studio.canvasState as { data?: unknown } | undefined;
    const canvas = studio.canvas ?? canvasState?.data ?? null;
    return {
      canvas,
      canvasLoading: studio.canvasLoading === true,
      canvasCached: studio.canvasCached === true,
      canvasState: canvasState ?? { kind: "ready", data: canvas },
      canvasError: studio.canvasError ?? null,
    };
  };
  const useCanvasActions = () => useStudio();
  return { useCanvasState, useCanvasActions };
});

vi.mock("../state/StudioContext", () => ({
  useStudio: () => state,
}));

const transport: UpdateTransport = {
  supported: () => false,
  currentVersion: async () => "0.14.0",
  check: async () => null,
  relaunch: async () => undefined,
};

const updateService = createUpdateService({ transport, storage: null, document: null });

const canvasData = {
  jobs: [{ id: "JOB-1", name: "Deploy services" }],
  steps: [
    { id: "STEP-1", name: "Define payload parameters", order: 1 },
    { id: "STEP-2", name: "Locate target endpoint", order: 2 },
  ],
  outcomes: [
    {
      id: "O-101",
      statement: "Minimize time spent syncing secrets",
      importance: 9,
      satisfaction: 2,
      opportunity_score: 16,
    },
    {
      id: "O-102",
      statement: "Minimize risk of configuration drift",
      importance: 8,
      satisfaction: 7,
      opportunity_score: 9,
    },
  ],
  source: "seed" as const,
};

const signal = {
  id: "sig-1",
  kind: "outcome_scored",
  title: "Outcome rescored: minimize deploy time",
  detail: "Opportunity moved from 7.00 to 16.00.",
  subject_kind: "outcome",
  subject_id: "O-101",
  severity: "notice",
  created_at: new Date().toISOString(),
  suppressed: false,
  fingerprint: "fp-1",
};

const setupBrief: StudioBrief = {
  product_name: "Shipwell",
  target_user: "Release engineers",
  job_statement: "Ship a hotfix without breaking the rollout",
  core_problem: "Deploys take a day",
  v2mom: { vision: "Every team ships the same afternoon it decides to." },
};

/** A surface rendered as the only page so landmark rules judge it fairly. */
function Surface({ children }: { children: React.ReactNode }) {
  return (
    <main>
      <h1 className="sr-only">Studio surface</h1>
      {children}
    </main>
  );
}

function renderWithUpdates(ui: React.ReactNode) {
  return render(
    <UpdateProvider service={updateService}>
      <OnboardingProvider enabled={false}>
        <SettingsProvider>{ui}</SettingsProvider>
      </OnboardingProvider>
    </UpdateProvider>,
  );
}

function TourOpener() {
  const { openTour } = useOnboarding();
  return (
    <button type="button" onClick={openTour}>
      Show me around
    </button>
  );
}

beforeEach(() => {
  localStorage.clear();
  state.canvasState = { kind: "ready", data: canvasData };
  state.canvas = null;
  state.brief = null;
  state.signals = [signal];
  state.unreadSignalCount = 1;
  state.briefing = null;
  state.dismissedBriefings = [];
});

describe("axe sweep", () => {
  it("passes the opportunity landscape in all three views", async () => {
    const { container } = renderWithUpdates(
      <Surface>
        <OpportunityLandscape />
      </Surface>,
    );

    await expectAccessible(container);

    fireEvent.click(screen.getByRole("button", { name: "Cards" }));
    await expectAccessible(container);

    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    await expectAccessible(container);
  });

  it("passes the job map", async () => {
    const { container } = renderWithUpdates(
      <Surface>
        <JobMap />
      </Surface>,
    );

    await expectAccessible(container);
  });

  it("passes the catch-up feed", async () => {
    const { container } = renderWithUpdates(
      <Surface>
        <CatchUpFeed />
      </Surface>,
    );

    await expectAccessible(container);
  });

  it("passes the morning briefing", async () => {
    state.briefing = {
      run_id: "run-1",
      created_at: new Date().toISOString(),
      items: [
        {
          kind: "added",
          text: "Two new quotes mention onboarding",
          record_id: "EV-1",
          record_kind: "evidence",
        },
        { kind: "changed", text: "O-101 rose to 16.0", record_id: "O-101", record_kind: "outcome" },
        { kind: "failed", text: "One schedule failed", record_id: "work-3", record_kind: "agent_work" },
      ],
    };

    const { container } = renderWithUpdates(
      <Surface>
        <BriefingBanner />
      </Surface>,
    );

    await expectAccessible(container);
  });

  it("passes the morning briefing when the night was empty", async () => {
    state.briefing = { run_id: "run-1", created_at: new Date().toISOString(), items: [] };

    const { container } = renderWithUpdates(
      <Surface>
        <BriefingBanner />
      </Surface>,
    );

    await expectAccessible(container);
  });

  it("passes the settings panel", async () => {
    const { container } = renderWithUpdates(
      <Surface>
        {/* The workspace panel supplies this h2 in the app; keep the levels honest here. */}
        <h2 className="sr-only">Settings</h2>
        <SettingsPanel />
      </Surface>,
    );

    await expectAccessible(container);
  });

  it("passes the first-run wizard", async () => {
    const { container } = render(
      <UpdateProvider service={updateService}>
        <OnboardingProvider enabled>
          <Surface>
            <FirstRunWizard />
            <TourOpener />
          </Surface>
        </OnboardingProvider>
      </UpdateProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Show me around" }));

    await expectAccessible(container);
  });

  it("passes the command palette with an option highlighted", async () => {
    const { container } = renderWithUpdates(
      <Surface>
        <Composer
          value="/"
          onChange={noop}
          onSubmit={noop}
          onCommand={noop}
          streaming={false}
          onStop={noop}
          inputRef={createRef<HTMLTextAreaElement>()}
        />
      </Surface>,
    );

    await expectAccessible(container);
  });

  it("passes the chat stage", async () => {
    // A settled run row (folded), the same row opened, and a write still
    // asking — the three states the transcript can show at once.
    state.messages = [
      {
        id: "a-1",
        parentId: null,
        role: "assistant",
        content: "Two jobs, one bet.",
        parts: [
          { kind: "reasoning", text: "Weighing the scored outcomes." },
          { kind: "tool", id: "c-1", name: "list_jobs", status: "ok" },
          { kind: "tool", id: "c-2", name: "get_outcomes", status: "ok" },
          { kind: "text", text: "Two jobs, one bet." },
          {
            kind: "tool",
            id: "c-3",
            name: "add_job",
            status: "running",
            approval: { id: "ap-1", prompt: "Add the retention job?" },
          },
        ],
      },
    ];
    const { container } = renderWithUpdates(
      <Surface>
        <StudioRuntimeProvider>
          <ChatStage />
        </StudioRuntimeProvider>
      </Surface>,
    );

    await expectAccessible(container);

    fireEvent.click(container.querySelector(".work-block__trigger") as HTMLElement);
    await expectAccessible(container);

    state.messages = [];
  });

  it("passes the changelog dialog", async () => {
    const { container } = renderWithUpdates(
      <Surface>
        <ChangelogModal isOpen onClose={noop} />
      </Surface>,
    );

    await waitFor(() => expect(container.querySelector(".changelog-modal__loading")).toBeNull());
    await expectAccessible(container);
  });

  it("passes the decision brief", async () => {
    // A board with outcomes and no captured records, which is the shape the
    // document is hardest on: a real decision to read, next to sections that
    // have to say plainly that they hold nothing.
    state.canvas = { ...canvasData, source: "local" };
    state.brief = setupBrief;

    const { container } = renderWithUpdates(
      <Surface>
        <BriefLens />
      </Surface>,
    );

    await expectAccessible(container);
  });

  it("passes the left navigation drawer in empty and populated states", async () => {
    state.conversationId = "c-1";
    state.conversations = [
      {
        id: "c-1",
        title: "Pricing research",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        head_id: null,
        turn_count: 2,
      },
    ];
    state.canvas = { ...canvasData, source: "local" };

    const { container, rerender } = renderWithUpdates(
      <StudioRuntimeProvider>
        <div className="shell">
          <LeftDrawer
            open
            isMobile={false}
            onClose={noop}
            onHome={noop}
            onNew={noop}
            onChangelog={noop}
          />
          <div className="shell__center">
            <ShellBar
              leftDrawerOpen
              rightDrawerOpen
              onToggleLeftDrawer={noop}
              onToggleRightDrawer={noop}
            />
            <ResizablePanelGroup orientation="horizontal">
              <ResizablePanel minSize="40%">
                <Surface>
                  <p>Conversation</p>
                </Surface>
              </ResizablePanel>
              <WorkspacePanel open />
            </ResizablePanelGroup>
          </div>
        </div>
      </StudioRuntimeProvider>,
    );

    await expectAccessible(container);

    state.conversationId = null;
    state.conversations = [];
    state.canvas = null;
    rerender(
      <UpdateProvider service={updateService}>
        <OnboardingProvider enabled={false}>
          <SettingsProvider>
            <StudioRuntimeProvider>
            <div className="shell">
              <LeftDrawer
                open
                isMobile={false}
                onClose={noop}
                onHome={noop}
                onNew={noop}
                onChangelog={noop}
              />
              <div className="shell__center">
                <ShellBar
                  leftDrawerOpen
                  rightDrawerOpen={false}
                  onToggleLeftDrawer={noop}
                  onToggleRightDrawer={noop}
                />
                <Surface>
                  <p>Empty canvas</p>
                </Surface>
              </div>
            </div>
            </StudioRuntimeProvider>
          </SettingsProvider>
        </OnboardingProvider>
      </UpdateProvider>,
    );

    await expectAccessible(container);
  });

  it("passes the search overlay with grouped hits", async () => {
    state.canvas = { ...canvasData, source: "local" };
    state.memory = [
      {
        id: "obs-1",
        kind: "constraint",
        category: "constraint",
        text: "We cannot sync secrets until the quarter closes.",
        data: {},
        status: "confirmed",
        confidence: 0.9,
        source_turn: 1,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },
    ];
    state.searchOpen = true;

    const { container } = renderWithUpdates(
      <Surface>
        <SearchBox />
      </Surface>,
    );

    fireEvent.change(screen.getByRole("searchbox", { name: "Search everything" }), {
      target: { value: "secrets" },
    });
    // Let the 250 ms debounce settle so the grouped list is on screen.
    await waitFor(() =>
      expect(screen.getByRole("group", { name: "Desired outcomes" })).toBeInTheDocument(),
    );

    await expectAccessible(container);

    state.searchOpen = false;
    state.memory = [];
  });
});
