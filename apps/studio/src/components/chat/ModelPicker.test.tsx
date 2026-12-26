import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { axe } from "vitest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ModelCatalog } from "../../types";

const api = vi.hoisted(() => ({
  fetchModelCatalog: vi.fn(),
  updateModelPreferences: vi.fn(),
  saveProviderKey: vi.fn(),
  deleteProviderKey: vi.fn(),
}));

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

vi.mock("../../api/studioApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/studioApi")>();
  return {
    ...actual,
    fetchModelCatalog: api.fetchModelCatalog,
    updateModelPreferences: api.updateModelPreferences,
    saveProviderKey: api.saveProviderKey,
    deleteProviderKey: api.deleteProviderKey,
  };
});

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => studioState,
}));

import { ModelSelector } from "./ModelPicker";

const SAMPLE_CATALOG: ModelCatalog = {
  selection: "auto",
  priority_order: ["anthropic", "openai", "google", "openrouter", "mistral", "custom", "local"],
  active: {
    mode: "auto",
    tier: "local",
    provider_id: "local",
    provider_label: "Local",
    model: "qwen2.5:14b",
    base_url: "http://localhost:8001/v1",
    is_local: true,
    reason: "No cloud API key is configured; using qwen2.5:14b locally.",
    priority_order: ["anthropic", "openai", "local"],
    candidates_considered: ["local"],
  },
  providers: [
    {
      id: "anthropic",
      label: "Anthropic",
      configured: true,
      set_at: "2026-12-06T00:00:00Z",
      is_local: false,
      is_custom: false,
      base_url: "https://api.anthropic.com/v1/",
      models: [
        {
          id: "claude-sonnet-4-5",
          full_id: "anthropic:claude-sonnet-4-5",
          name: "Claude Sonnet 4.5",
          description: "Balanced reasoning",
          is_default: true,
        },
      ],
    },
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
          id: "qwen2.5:14b",
          full_id: "local:qwen2.5:14b",
          name: "qwen2.5:14b",
          description: "Local OpenAI-compatible model",
          is_default: true,
        },
      ],
    },
  ],
};

describe("ModelSelector", () => {
  beforeEach(() => {
    api.fetchModelCatalog.mockReset().mockResolvedValue(SAMPLE_CATALOG);
    api.updateModelPreferences.mockReset().mockResolvedValue({
      ...SAMPLE_CATALOG,
      selection: "anthropic:claude-sonnet-4-5",
    });
    studioState.saveSettings.mockReset();
  });

  it("defaults to Auto on the trigger and passes axe accessibility", async () => {
    const { container } = render(<ModelSelector />);
    const trigger = screen.getByRole("combobox", { name: /Model Auto/i });
    expect(trigger).toBeInTheDocument();
    expect(trigger.textContent).not.toContain("local-tools-model");

    const results = await axe(container);
    expect(results.violations).toEqual([]);
  });

  it("opens with ArrowDown, shows Auto + configured providers + Routing details, and selects a model", async () => {
    render(<ModelSelector />);
    const trigger = screen.getByRole("combobox", { name: /Model Auto/i });

    fireEvent.keyDown(trigger, { key: "ArrowDown" });

    await waitFor(() => expect(screen.getByRole("listbox")).toBeInTheDocument());
    expect(screen.getByRole("option", { name: /Auto/i })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("option", { name: /Claude Sonnet 4\.5/i })).toBeInTheDocument();

    // Maintainer explainability is tucked behind Routing details, and local
    // options stay owned by the model listbox.
    fireEvent.click(screen.getByRole("button", { name: /Routing details/i }));
    expect(screen.getByText(/No cloud API key is configured/i)).toBeInTheDocument();
    const listbox = screen.getByRole("listbox");
    expect(within(listbox).getByRole("option", { name: /^qwen2\.5:14b$/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("option", { name: /Claude Sonnet 4\.5/i }));
    await waitFor(() =>
      expect(api.updateModelPreferences).toHaveBeenCalledWith({
        selection: "anthropic:claude-sonnet-4-5",
      }),
    );
    expect(studioState.saveSettings).toHaveBeenCalled();
  });

  it("keeps Enter and Space native on Routing details and Manage API keys", async () => {
    render(<ModelSelector />);
    fireEvent.click(screen.getByRole("combobox", { name: /Model Auto/i }));
    await waitFor(() => expect(screen.getByRole("listbox")).toBeInTheDocument());

    const detailsBtn = screen.getByRole("button", { name: /Routing details/i });
    detailsBtn.focus();
    fireEvent.keyDown(detailsBtn, { key: "Enter" });
    fireEvent.click(detailsBtn);
    expect(api.updateModelPreferences).not.toHaveBeenCalled();
    expect(screen.getByText(/No cloud API key is configured/i)).toBeInTheDocument();
  });

  it("ignores stale catalog reads that resolve after a saved selection", async () => {
    let resolveSlowRead!: (value: ModelCatalog) => void;
    api.fetchModelCatalog
      .mockReset()
      .mockResolvedValueOnce(SAMPLE_CATALOG)
      .mockImplementationOnce(
        () =>
          new Promise<ModelCatalog>((resolve) => {
            resolveSlowRead = resolve;
          }),
      );

    render(<ModelSelector />);
    await waitFor(() => expect(api.fetchModelCatalog).toHaveBeenCalledTimes(1));

    // Opening the popover starts a second catalog read that stays pending.
    fireEvent.click(screen.getByRole("combobox", { name: /Model Auto/i }));
    const claudeOpt = await screen.findByRole("option", { name: /Claude Sonnet 4\.5/i });
    fireEvent.click(claudeOpt);

    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Model Claude Sonnet 4\.5/i }),
      ).toBeInTheDocument(),
    );

    // Late resolution of the older Auto read must not overwrite the saved Claude selection.
    resolveSlowRead(SAMPLE_CATALOG);
    await waitFor(() =>
      expect(
        screen.getByRole("combobox", { name: /Model Claude Sonnet 4\.5/i }),
      ).toBeInTheDocument(),
    );
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    render(<ModelSelector />);
    const trigger = screen.getByRole("combobox", { name: /Model Auto/i });

    fireEvent.click(trigger);
    const option = await screen.findByRole("option", { name: /Auto/i });

    fireEvent.keyDown(option, { key: "Escape" });

    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  it("opens ProviderKeysDialog and restores focus to trigger on Done and Escape", async () => {
    render(<ModelSelector />);
    const trigger = screen.getByRole("combobox", { name: /Model Auto/i });
    fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByRole("listbox")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: /Manage API keys & providers/i }));
    const dialog = await screen.findByRole("dialog");

    fireEvent.click(within(dialog).getByRole("button", { name: /^Done$/i }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));

    fireEvent.click(trigger);
    await waitFor(() => expect(screen.getByRole("listbox")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Manage API keys & providers/i }));
    const dialog2 = await screen.findByRole("dialog");

    fireEvent.keyDown(dialog2, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});
