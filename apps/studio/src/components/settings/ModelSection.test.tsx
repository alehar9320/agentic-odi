import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import type { StudioConfig } from "../../types";
import { ModelSection } from "./sections/ModelSection";

const studioState = vi.hoisted(() => ({
  settings: {
    base_url: "http://localhost:8001/v1",
    api_key: "local",
    model_name: "local-tools-model",
    mcp_url: "http://localhost:8000/mcp",
    model_selection: "auto",
  },
  saveSettings: vi.fn(),
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => studioState,
}));

// The key control asks the sidecar for a key's state on mount; a unit test does
// not need a live sidecar, and no test here reads a stored value. The model
// picker also reads the catalog on mount, so stub that too.
vi.mock("../../api/studioApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/studioApi")>()),
  fetchModelKeyStatus: vi.fn().mockResolvedValue({ configured: false, set_at: null }),
  saveModelKey: vi.fn().mockResolvedValue({ configured: true, set_at: "2026-01-01T00:00:00Z" }),
  fetchModelCatalog: vi.fn().mockResolvedValue({
    selection: "auto",
    priority_order: [],
    active: {
      mode: "auto",
      tier: "local",
      provider_id: "local",
      provider_label: "Local",
      model: "local-tools-model",
      base_url: "http://localhost:8001/v1",
      is_local: true,
      reason: "Using the local model.",
      priority_order: [],
      candidates_considered: ["local"],
    },
    providers: [],
  }),
  updateModelPreferences: vi.fn(),
}));

const settings: StudioConfig = {
  base_url: "http://localhost:8001/v1",
  api_key: "local",
  model_name: "local-tools-model",
  mcp_url: "http://localhost:8000/mcp",
  model_selection: "auto",
};

function renderSection(overrides: Partial<Parameters<typeof ModelSection>[0]> = {}) {
  const props = {
    settings,
    saveSettings: vi.fn(),
    models: [] as string[],
    modelsLoading: false,
    modelsMessage: null as string | null,
    refreshModels: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
  return { ...render(<ModelSection {...props} />), props };
}

describe("ModelSection", () => {
  it("offers the endpoint's models as suggestions and keeps typing free", () => {
    renderSection({ models: ["local-tools-model", "qwen3-8b"] });

    const model = screen.getByLabelText(/^Model pick from your endpoint/i);
    expect(model).toHaveAttribute("list", "studio-model-options");
    expect(document.getElementById("studio-model-options")?.children).toHaveLength(2);
    expect(screen.getByText(/2 models available/i)).toBeInTheDocument();
  });

  it("says why there is no catalog instead of pretending the list is empty", () => {
    const refreshModels = vi.fn().mockResolvedValue(undefined);
    renderSection({
      models: [],
      modelsMessage: "connection_error: connection refused",
      refreshModels,
    });

    expect(screen.getByLabelText(/^Model pick from your endpoint/i)).not.toHaveAttribute("list");
    expect(screen.getByText(/connection refused/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /find models/i }));
    expect(refreshModels).toHaveBeenCalled();
  });

  it("never renders a stored key, only its state, and offers a replace action", async () => {
    renderSection();

    // The value is not in the DOM: the control reports only that a key is set.
    expect(screen.queryByDisplayValue("local")).toBeNull();
    const replace = await screen.findByRole("button", { name: /replace key/i });
    fireEvent.click(replace);

    const input = screen.getByLabelText("API key") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.value).toBe("");
  });

  it("saves a changed model when the field is left and says so once", () => {
    const { props } = renderSection();

    const model = screen.getByLabelText(/^Model pick from your endpoint/i);
    fireEvent.change(model, { target: { value: "qwen3-8b" } });
    expect(props.saveSettings).not.toHaveBeenCalled();

    fireEvent.blur(model);
    expect(props.saveSettings).toHaveBeenCalledTimes(1);
    expect(props.saveSettings).toHaveBeenCalledWith(
      expect.objectContaining({ model_name: "qwen3-8b" }),
    );
    expect(screen.getByText("Saved")).toBeInTheDocument();
  });

  it("refuses an invalid URL beside the field and keeps the old value in use", () => {
    const { props } = renderSection();

    const baseUrl = screen.getByLabelText("Base URL");
    fireEvent.change(baseUrl, { target: { value: "not a url" } });
    fireEvent.blur(baseUrl);

    expect(props.saveSettings).not.toHaveBeenCalled();
    expect((screen.getByRole("alert")).textContent).toMatch(/not saved/i);
    expect(screen.queryByText("Saved")).toBeNull();
  });
});
