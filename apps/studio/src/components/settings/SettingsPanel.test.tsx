import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

vi.mock("../../api/studioApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/studioApi")>();
  return {
    ...actual,
    getStorageFacts: vi.fn().mockResolvedValue({ kind: "browser", bytes: 0 }),
    getDataStatus: vi.fn().mockResolvedValue({ stores: [] }),
    exportWorkspace: vi.fn(),
    importWorkspace: vi.fn(),
  };
});

import { useStudio, type StudioContextValue } from "../../state/StudioContext";
import { SettingsPanel } from "../SettingsPanel";

const stubContext = {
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
  sidecarReachable: true,
  pushToast: vi.fn(),
  connectors: [],
  presets: [],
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
} as unknown as StudioContextValue;

describe("SettingsPanel", () => {
  it("swaps the pane when another section is chosen", async () => {
    vi.mocked(useStudio).mockReturnValue(stubContext);

    render(<SettingsPanel />);

    fireEvent.click(screen.getByRole("button", { name: "Data" }));

    expect(
      await screen.findByText("Where your work lives and tools to move it."),
    ).toBeInTheDocument();
    expect(screen.getAllByRole("heading", { name: "Data", level: 2 }).length).toBeGreaterThan(0);
  });
});