import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FirstRunWizard, OnboardingProvider } from "../onboarding";
import { UpdateProvider, createUpdateService } from "../updater";
import type { UpdateTransport } from "../updater/types";
import { SettingsPanel } from "./SettingsPanel";
import { EMPTY_CONFIG } from "../state/settings/SettingsContext";
import { STUDIO_VERSION } from "../lib/version";

// The key control asks the sidecar for a key's state on mount; the panel tests
// do not exercise that path, so it is answered without a live sidecar.
vi.mock("../api/studioApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../api/studioApi")>()),
  fetchModelKeyStatus: vi.fn().mockResolvedValue({ configured: false, set_at: null }),
  saveModelKey: vi.fn().mockResolvedValue({ configured: true, set_at: "2026-01-01T00:00:00Z" }),
}));

vi.mock("../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { useStudio } from "../state/StudioContext";
import type { StudioContextValue } from "../state/StudioContext";

const transport: UpdateTransport = {
  supported: () => false,
  currentVersion: async () => "0.11.0",
  check: async () => null,
  relaunch: async () => undefined,
};

const service = createUpdateService({
  transport,
  storage: null,
  document: null,
});

const stubContext = (overrides: Record<string, unknown> = {}) =>
  ({
    settings: { base_url: "http://x", api_key: "k", model_name: "m", mcp_url: "u", display_name: "" },
    saveSettings: vi.fn(),
    displayName: "Ada",
    setDisplayName: vi.fn(),
    brief: null,
    openSetup: vi.fn(),
    closeSetup: vi.fn(),
    clearChat: vi.fn(),
    refreshCanvas: vi.fn().mockResolvedValue(undefined),
    llmHealth: { healthy: null, message: "" },
    models: [] as string[],
    modelsLoading: false,
    modelsMessage: null as string | null,
    refreshModels: vi.fn().mockResolvedValue(undefined),
    mcpReachable: false,
    pushToast: vi.fn(),
    connectorsLoading: false,
    presetsLoading: false,
    connectors: [{ name: "notion", kind: "mcp", enabled: true }],
    presets: [
      {
        id: "notion",
        label: "Notion",
        area: "voice-of-customer",
        summary: "s",
        url: "u",
        auth: "oauth",
        env_vars: [],
        headers: {},
        docs: "d",
        tools: [],
        is_recommended: true,
      },
    ],
    addConnector: vi.fn().mockResolvedValue({ ok: true, name: "notion" }),
    deleteConnector: vi.fn().mockResolvedValue({ ok: true, name: "notion" }),
    refreshConnectors: vi.fn().mockResolvedValue(undefined),
    refreshPresets: vi.fn().mockResolvedValue(undefined),
    refreshCapabilities: vi.fn().mockResolvedValue(undefined),
    surveyConnections: vi.fn().mockResolvedValue({
      sidecarReachable: true,
      mcpReachable: false,
      llmHealthy: true,
      llmMessage: "ok",
    }),
    capabilities: [],
    ...overrides,
  }) as unknown as StudioContextValue;

function renderPanel() {
  return render(
    <UpdateProvider service={service}>
      <OnboardingProvider enabled={false}>
        <SettingsPanel />
      </OnboardingProvider>
    </UpdateProvider>,
  );
}

/** The index is the only door to a section; Model opens first. */
function openSection(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

beforeEach(() => {
  window.localStorage.clear();
});

describe("SettingsPanel sections", () => {
  it("offers seven named sections in order and opens Model first", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());

    renderPanel();

    const index = screen.getByRole("navigation", { name: "Settings sections" });
    expect(
      within(index)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual([
      "Profile",
      "Model",
      "Appearance",
      "Connections",
      "Data",
      "Updates",
      "About",
    ]);
    expect(within(index).getByRole("button", { name: "Model" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    expect(screen.getByLabelText(/^Model pick from your endpoint/i)).toBeInTheDocument();
  });

  it("renders one section at a time", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());

    renderPanel();

    // Model is open; Connections is not until it is asked for.
    expect(screen.queryByLabelText("MCP server URL")).toBeNull();
    openSection("Connections");
    expect(screen.getByLabelText("MCP server URL")).toBeInTheDocument();
    expect(screen.queryByLabelText(/^Model pick from your endpoint/i)).toBeNull();
  });

  it("remembers the open section and falls back to Model for an unknown id", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());

    const first = renderPanel();
    openSection("About");
    expect(window.localStorage.getItem("studio.settings.section")).toBe("settings-about");
    first.unmount();

    renderPanel();
    expect(screen.getByRole("button", { name: "About" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByRole("region", { name: "About" })).toBeInTheDocument();
  });

  it("falls back to Model when the stored section is no longer one", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());
    window.localStorage.setItem("studio.settings.section", "settings-retired");

    renderPanel();

    expect(screen.getByRole("button", { name: "Model" })).toHaveAttribute("aria-current", "true");
    expect(screen.getByLabelText(/^Model pick from your endpoint/i)).toBeInTheDocument();
  });
});

describe("SettingsPanel browser mode (#1698)", () => {
  it("switches Model to tab-only key and Test connection when the sidecar is unreachable", async () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        settings: { ...EMPTY_CONFIG },
        sidecarReachable: false,
        surveyConnections: vi.fn().mockResolvedValue({
          sidecarReachable: false,
          mcpReachable: false,
          llmHealthy: false,
          llmMessage: "The studio sidecar isn't configured.",
        }),
      }),
    );

    renderPanel();

    expect(
      await screen.findByText(
        "No model connected - you're using the built-in assistant on this device.",
      ),
    ).toBeVisible();
    expect(screen.getByLabelText("Base URL")).toHaveValue("");
    expect(screen.getByLabelText(/^Model pick from your endpoint/i)).toHaveValue("");
    expect(screen.getByLabelText("API key")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Test connection" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Save key" })).toBeNull();
  });
});

describe("SettingsPanel model catalog", () => {
  it("offers the endpoint's models as suggestions and keeps typing free", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ models: ["local-tools-model", "qwen3-8b"] }),
    );

    renderPanel();

    const model = screen.getByLabelText(/^Model pick from your endpoint/i);
    expect(model).toHaveAttribute("list", "studio-model-options");
    expect(document.getElementById("studio-model-options")?.children).toHaveLength(2);
    expect(screen.getByText(/2 models available/i)).toBeInTheDocument();
  });

  it("says why there is no catalog instead of pretending the list is empty", () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ models: [], modelsMessage: "connection_error: connection refused", refreshModels: refresh }),
    );

    renderPanel();

    expect(screen.getByLabelText(/^Model pick from your endpoint/i)).not.toHaveAttribute("list");
    expect(screen.getByText(/connection refused/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /find models/i }));
    expect(refresh).toHaveBeenCalled();
  });
});

describe("SettingsPanel connectors", () => {
  it("renders registered connectors and removes one on click", () => {
    const del = vi.fn().mockResolvedValue({ ok: true, name: "notion" });
    vi.mocked(useStudio).mockReturnValue(stubContext({ deleteConnector: del }));

    renderPanel();
    openSection("Connections");

    expect(screen.getAllByText(/notion/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: /remove notion/i }));
    expect(del).toHaveBeenCalledWith("notion");
  });

  it("groups presets by capability area with id, auth, and a connect control", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext({ connectors: [] }));

    renderPanel();
    openSection("Connections");

    expect(
      screen.getByRole("region", { name: /voice of customer/i }),
    ).toBeInTheDocument();
    expect(screen.getByText("notion")).toBeInTheDocument();
    expect(screen.getByText(/OAuth/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /connect notion/i })).toBeInTheDocument();
  });

  it("adds a connector from its row", () => {
    const add = vi.fn().mockResolvedValue({ ok: true, name: "notion" });
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ addConnector: add, connectors: [] }),
    );

    renderPanel();
    openSection("Connections");

    fireEvent.click(screen.getByRole("button", { name: /connect notion/i }));
    expect(add).toHaveBeenCalledWith({ preset: "notion" });
  });

  it("does not pretend unconnectable sources are connection rows", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());

    renderPanel();
    openSection("Connections");

    expect(screen.queryByText(/gong transcripts/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/slack friction stream/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/product telemetry/i)).not.toBeInTheDocument();
    expect(screen.getByText(/no data source is connected yet/i)).toBeInTheDocument();
  });

  it("toggles API key visibility", async () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());

    renderPanel();

    fireEvent.click(await screen.findByRole("button", { name: /replace key/i }));

    const input = screen.getByLabelText("API key") as HTMLInputElement;
    expect(input.type).toBe("password");
  });

  it("shows an empty state when no connectors are registered", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext({ connectors: [] }));

    renderPanel();
    openSection("Connections");

    expect(screen.getByText(/no connectors registered/i)).toBeInTheDocument();
  });
});

describe("SettingsPanel connector catalog failures", () => {
  it("shows the catalog failure with a retry instead of an empty select", () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        presets: [],
        presetError: {
          code: "mcp_unreachable",
          message: "The connector catalog is unreachable.",
          suggestion: "Check that the sidecar is running, then try again.",
          retryable: true,
        },
        refreshPresets: refresh,
      }),
    );

    renderPanel();
    openSection("Connections");

    expect(screen.getByRole("alert").textContent).toContain(
      "The connector catalog is unreachable.",
    );

    fireEvent.click(screen.getByRole("button", { name: /retry/i }));
    expect(refresh).toHaveBeenCalled();
  });

  it("offers no connect control while the catalog is in error", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        presets: [],
        presetError: {
          code: "mcp_unreachable",
          message: "The connector catalog is unreachable.",
          retryable: true,
        },
      }),
    );

    renderPanel();
    openSection("Connections");

    expect(screen.queryByRole("button", { name: /^connect /i })).toBeNull();
  });
});

describe("SettingsPanel connector list failures", () => {
  it("shows the failure instead of claiming there are no connectors", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        connectors: [],
        connectorsError: {
          code: "mcp_unreachable",
          message: "The connector list is unreachable.",
          suggestion: "Check that the sidecar is running, then try again.",
          retryable: true,
        },
      }),
    );

    renderPanel();
    openSection("Connections");

    expect(screen.getByRole("alert").textContent).toContain("The connector list is unreachable.");
    expect(screen.queryByText(/no connectors registered/i)).toBeNull();
  });
});

describe("SettingsPanel capabilities", () => {
  it("renders each capability with its status", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        capabilities: [
          {
            id: "local-data",
            label: "Local canvas data",
            description: "Jobs, steps, and outcomes stored in your browser.",
            status: "available",
          },
          {
            id: "sidecar-llm",
            label: "Sidecar model proxy",
            description: "Streams model responses through the local Python sidecar.",
            status: "unavailable",
            reason: "Sidecar unreachable.",
          },
        ],
      }),
    );

    renderPanel();
    openSection("Connections");

    const dataRow = screen.getByText(/local canvas data/i).closest("li");
    expect(dataRow).toBeInTheDocument();
    expect(dataRow).toHaveTextContent("available");

    const llmRow = screen.getByText(/sidecar model proxy/i).closest("li");
    expect(llmRow).toBeInTheDocument();
    expect(llmRow?.textContent).toMatch(/optional \(local service\)/i);
  });

  it("groups capabilities and explains an unavailable row in one sentence (#517)", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        capabilities: [
          {
            id: "local-data",
            label: "Local canvas data",
            description: "Jobs, steps, and outcomes stored in your browser.",
            status: "available",
          },
          {
            id: "endpoint-model",
            label: "Configured",
            description: "Calls the model endpoint you configured in Settings directly.",
            status: "unavailable",
            reason: "raw probe failure detail",
          },
          {
            id: "sidecar-mcp",
            label: "Sidecar MCP",
            description: "Runs MCP servers through the sidecar.",
            status: "unavailable",
          },
        ],
      }),
    );

    renderPanel();
    openSection("Connections");

    expect(screen.getByText(/On this device/i)).toBeInTheDocument();
    expect(screen.getByText(/Needs a model/i)).toBeInTheDocument();
    expect(screen.getByText(/Needs the sidecar/i)).toBeInTheDocument();

    const row = screen.getByText("Configured").closest("li");
    expect(row?.textContent).toMatch(/No model endpoint is reachable/i);
    expect(row?.textContent).not.toMatch(/raw probe failure detail/i);
  });

  it("says a configured endpoint is not checked instead of unavailable (#515)", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        capabilities: [
          {
            id: "endpoint-model",
            label: "Configured",
            description: "Calls the model endpoint you configured in Settings directly.",
            status: "unknown",
          },
        ],
      }),
    );

    renderPanel();
    openSection("Connections");

    const row = screen.getByText("Configured").closest("li");
    expect(row?.textContent).toMatch(/configured, not checked/i);
    expect(row?.textContent).not.toMatch(/unavailable/i);
  });

  it("renders a downloadable capability as needs setup, never available", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        capabilities: [
          {
            id: "browser-model",
            label: "Browser built-in model",
            description: "Uses the browser's built-in large language model when present.",
            status: "downloadable",
            reason: "The browser can download this model. It is not ready yet.",
          },
        ],
      }),
    );

    renderPanel();
    openSection("Connections");

    const row = screen.getByText(/browser built-in model/i).closest("li");
    expect(row).toBeInTheDocument();
    expect(row).toHaveTextContent("needs setup");
    expect(row).toHaveTextContent("not ready yet");
    expect(row).not.toHaveTextContent("available");
  });

  it("reports finding-support capabilities as unavailable with their reasons (#741)", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        capabilities: [
          {
            id: "remedies",
            label: "Suggested ways to fix a finding",
            description:
              "Computes remedies for a finding. The interface exists; nothing fills it yet, so the panel shows labelled examples.",
            status: "unavailable",
            reason: "No backend computes remedies yet.",
          },
          {
            id: "session-verbatims",
            label: "Customer quotes and session data",
            description:
              "Reads the quotes behind a finding. The interface exists; the store has no session or verbatim layer yet.",
            status: "unavailable",
            reason: "No session or verbatim layer in the store yet.",
          },
        ],
      }),
    );

    renderPanel();
    openSection("Connections");

    // The row uses the one blocked-reason vocabulary rather than the registry's
    // raw probe detail, so the sentence explains what the person sees now.
    const remediesRow = screen.getByText(/suggested ways to fix a finding/i).closest("li");
    expect(remediesRow).toHaveTextContent(
      "unavailable — Nothing computes suggested fixes yet, so the panel shows labelled examples.",
    );
    const quotesRow = screen.getByText(/customer quotes and session data/i).closest("li");
    expect(quotesRow).toHaveTextContent(
      "unavailable — Nothing reads customer quotes yet, so the panel shows labelled examples.",
    );
  });
});

describe("SettingsPanel about section", () => {
  it("reports the build facts and the product essay, not the updater", async () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());

    // A browser build has no desktop version to report, so About shows the
    // build version (#799) beside the commit, date, platform, and essay.
    const aboutService = createUpdateService({
      transport: {
        supported: () => false,
        currentVersion: async () => "0.11.0",
        check: async () => null,
        relaunch: async () => undefined,
      },
      storage: null,
      document: null,
    });
    render(
      <UpdateProvider service={aboutService}>
        <OnboardingProvider enabled={false}>
          <SettingsPanel />
        </OnboardingProvider>
      </UpdateProvider>,
    );
    openSection("About");

    const about = screen.getByRole("region", { name: "About" });
    expect(within(about).getByText(`v${STUDIO_VERSION}`)).toBeInTheDocument();
    expect(within(about).getByText(__STUDIO_BUILD_COMMIT__)).toBeInTheDocument();
    expect(within(about).getByText(__STUDIO_BUILD_DATE__)).toBeInTheDocument();
    expect(within(about).getByText(/macOS|Windows|Linux|Desktop/)).toBeInTheDocument();
    expect(within(about).getByText(/canvas of human intent/i)).toBeInTheDocument();
    // The updater's state belongs to the Updates row, not About.
    expect(within(about).queryByText(aboutService.statusLine())).not.toBeInTheDocument();
  });
});

describe("SettingsPanel tour entry", () => {
  it("shows a single 'Take the tour' link and opens the tour from it", async () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());

    render(
      <UpdateProvider service={service}>
        <OnboardingProvider enabled={true}>
          <SettingsPanel />
          <FirstRunWizard />
        </OnboardingProvider>
      </UpdateProvider>,
    );
    openSection("About");

    const tourLinks = screen.getAllByRole("button", { name: "Take the tour" });
    expect(tourLinks).toHaveLength(1);

    fireEvent.click(tourLinks[0]);
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
  });

  // #799: in a browser or installed PWA the updater has no version to report,
  // so About used to render "—". It must show the build version instead, and
  // never a dash.
  it("shows the build version when the updater transport is unsupported", async () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());

    const browserService = createUpdateService({
      transport: {
        supported: () => false,
        currentVersion: async () => "0.11.0",
        check: async () => null,
        relaunch: async () => undefined,
      },
      storage: null,
      document: null,
    });
    render(
      <UpdateProvider service={browserService}>
        <OnboardingProvider enabled={false}>
          <SettingsPanel />
        </OnboardingProvider>
      </UpdateProvider>,
    );
    openSection("About");

    openSection("About");
    const about = screen.getByRole("region", { name: "About" });
    await waitFor(() => expect(browserService.getSnapshot().phase).not.toBe("checking"));

    expect(within(about).getByText(`v${STUDIO_VERSION}`)).toBeInTheDocument();
    expect(within(about).queryByText("—")).not.toBeInTheDocument();
  });
});

describe("SettingsPanel connection survey", () => {
  it("answers its own rows without telling the rest of the studio", async () => {
    // #309: opening a settings panel is a question about connections, not a request to
    // restyle the window. The measurement belongs to the panel; the recorder that can
    // raise "the sidecar isn't running" only runs when the person presses Recheck.
    const surveyConnections = vi.fn().mockResolvedValue({
      sidecarReachable: false,
      mcpReachable: false,
      llmHealthy: false,
      llmMessage: "connection refused",
    });
    const recheckConnections = vi.fn().mockResolvedValue(undefined);
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        surveyConnections,
        recheckConnections,
        sidecarReachable: null,
        llmHealth: { healthy: null, message: "" },
      }),
    );

    renderPanel();
    openSection("Connections");

    expect(await screen.findByText("optional — not connected")).toBeInTheDocument();
    expect(surveyConnections).toHaveBeenCalledOnce();
    expect(recheckConnections).not.toHaveBeenCalled();
  });
});

describe("SettingsPanel section modules", () => {
  it("gives every section module exactly one home in the index", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());

    renderPanel();

    // Model owns the endpoint controls and nothing else is on screen with it.
    expect(screen.getByRole("heading", { name: /^model$/i })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /studio bridge/i })).toBeNull();

    openSection("Connections");
    expect(screen.getByRole("heading", { name: /studio bridge/i })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: /^model$/i })).toBeNull();

    openSection("Profile");
    expect(screen.getByLabelText(/your name/i)).toBeInTheDocument();

    openSection("Data");
    expect(screen.getByRole("heading", { name: /^data$/i })).toBeInTheDocument();

    openSection("Updates");
    expect(screen.getByRole("region", { name: "Updates" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: /^install$/i })).toBeInTheDocument();

    openSection("About");
    expect(screen.getByRole("region", { name: "About" })).toBeInTheDocument();
  });

  it("keeps the Model section usable when the connector fetch fails", () => {
    // #531: a broken connector fetch shows the Connections error and leaves the
    // model controls working, because each section owns its failure.
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        connectors: [],
        connectorsError: {
          code: "mcp_unreachable",
          message: "The connector list is unreachable.",
          suggestion: "Check that the sidecar is running, then try again.",
          retryable: true,
        },
        models: ["local-tools-model"],
      }),
    );

    renderPanel();
    openSection("Connections");

    expect(screen.getByRole("alert").textContent).toContain("The connector list is unreachable.");

    openSection("Model");
    expect(screen.getByLabelText(/^Model pick from your endpoint/i)).toHaveValue("m");
    expect(screen.getByLabelText("Base URL")).toHaveValue("http://x");
  });
});
