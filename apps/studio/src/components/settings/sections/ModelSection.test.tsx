import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { healthLlm, fetchModelKeyStatus, saveModelKey } from "../../../api/studioApi";
import { capabilityRegistry } from "../../../bff/capabilities/registry";
import { hostPolicyBlockedReason } from "../../../lib/blockedReason";
import { EMPTY_CONFIG } from "../../../state/settings/SettingsContext";
import { ModelSection } from "./ModelSection";

vi.mock("../../../api/studioApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../api/studioApi")>()),
  healthLlm: vi.fn(),
  fetchModelKeyStatus: vi.fn(),
  saveModelKey: vi.fn(),
  fetchModels: vi.fn(),
}));

const props = (overrides: Partial<Parameters<typeof ModelSection>[0]> = {}) => ({
  settings: { ...EMPTY_CONFIG },
  saveSettings: vi.fn(),
  models: [] as string[],
  modelsLoading: false,
  modelsMessage: null as string | null,
  refreshModels: vi.fn(),
  transport: "browser" as const,
  ...overrides,
});

const baseInput = () => screen.getByLabelText("Base URL") as HTMLInputElement;
const modelInput = () => screen.getByLabelText(/^Model/) as HTMLInputElement;
const keyInput = () => screen.getByLabelText("API key") as HTMLInputElement;

describe("ModelSection browser mode (#1698)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(healthLlm).mockResolvedValue({ healthy: true, message: "ok" });
    vi.mocked(fetchModelKeyStatus).mockResolvedValue({ configured: false, set_at: null });
    vi.mocked(saveModelKey).mockResolvedValue({ configured: true, set_at: "2026-01-01T00:00:00Z" });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts empty, shows the built-in assistant, and never touches the sidecar key store", () => {
    render(<ModelSection {...props()} />);

    expect(baseInput()).toHaveValue("");
    expect(modelInput()).toHaveValue("");
    expect(keyInput()).toHaveValue("");
    expect(
      screen.getByText(
        "No model connected - you're using the built-in assistant on this device.",
      ),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Test connection" })).toBeEnabled();
    expect(healthLlm).not.toHaveBeenCalled();
    expect(fetchModelKeyStatus).not.toHaveBeenCalled();
    expect(saveModelKey).not.toHaveBeenCalled();
  });

  it("shows the host-policy sentence and sends nothing when the endpoint is refused", async () => {
    const refusal = vi
      .spyOn(capabilityRegistry, "modelOriginRefusal")
      .mockResolvedValue(hostPolicyBlockedReason("https://blocked.example").sentence);
    const saveSettings = vi.fn();
    render(<ModelSection {...props({ saveSettings })} />);

    fireEvent.change(baseInput(), { target: { value: "https://blocked.example/v1" } });
    fireEvent.blur(baseInput());
    fireEvent.change(modelInput(), { target: { value: "m" } });
    fireEvent.blur(modelInput());
    fireEvent.change(keyInput(), { target: { value: "sk-test" } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));

    expect(await screen.findByText(hostPolicyBlockedReason("https://blocked.example").sentence))
      .toBeVisible();
    expect(healthLlm).not.toHaveBeenCalled();
    // The endpoint is refused, so no call may carry its key. Blur saves the
    // endpoint itself, which is what the person typed; the key is never saved.
    expect(saveSettings.mock.calls.some(([config]) => config.api_key === "sk-test")).toBe(
      false,
    );
    expect(refusal).toHaveBeenCalledWith("https://blocked.example/v1");
  });

  it("saves the endpoint and tab-only key, tests it, and reports the answer", async () => {
    vi.spyOn(capabilityRegistry, "modelOriginRefusal").mockResolvedValue(null);
    const saveSettings = vi.fn();
    render(<ModelSection {...props({ saveSettings })} />);

    fireEvent.change(baseInput(), { target: { value: "https://api.openai.com/v1" } });
    fireEvent.blur(baseInput());
    fireEvent.change(modelInput(), { target: { value: "gpt-test" } });
    fireEvent.blur(modelInput());
    fireEvent.change(keyInput(), { target: { value: "sk-test" } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));

    expect(await screen.findByText("The model answered.")).toBeVisible();
    expect(healthLlm).toHaveBeenCalledWith({
      base_url: "https://api.openai.com/v1",
      api_key: "sk-test",
      model: "gpt-test",
    });
    expect(saveSettings.mock.calls.at(-1)).toEqual([
      {
        ...EMPTY_CONFIG,
        base_url: "https://api.openai.com/v1",
        model_name: "gpt-test",
        api_key: "sk-test",
      },
    ]);
  });

  it("keeps the sidecar key control and its load in sidecar mode", async () => {
    render(
      <ModelSection
        {...props({
          transport: "sidecar",
          settings: { ...EMPTY_CONFIG, api_key: "local" },
        })}
      />,
    );

    expect(await screen.findByRole("button", { name: "Save key" })).toBeInTheDocument();
    expect(screen.getByLabelText("API key")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Test connection" })).toBeNull();
    expect(fetchModelKeyStatus).toHaveBeenCalled();
    expect(saveModelKey).not.toHaveBeenCalled();
    expect(healthLlm).not.toHaveBeenCalled();
  });
});