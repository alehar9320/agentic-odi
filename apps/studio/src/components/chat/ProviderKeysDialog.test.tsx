import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { axe } from "vitest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ModelCatalog } from "../../types";

const api = vi.hoisted(() => ({
  saveProviderKey: vi.fn(),
  deleteProviderKey: vi.fn(),
  updateModelPreferences: vi.fn(),
}));

vi.mock("../../api/studioApi", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/studioApi")>();
  return {
    ...actual,
    saveProviderKey: api.saveProviderKey,
    deleteProviderKey: api.deleteProviderKey,
    updateModelPreferences: api.updateModelPreferences,
  };
});

import { ProviderKeysDialog } from "./ProviderKeysDialog";

const CATALOG: ModelCatalog = {
  selection: "auto",
  priority_order: ["anthropic", "openai", "custom", "local"],
  active: {
    mode: "auto",
    tier: "deterministic",
    provider_id: "deterministic",
    provider_label: "Deterministic",
    model: "deterministic",
    base_url: "",
    is_local: false,
    reason: "No cloud API key is configured.",
    priority_order: ["anthropic", "openai", "custom", "local"],
    candidates_considered: [],
  },
  providers: [
    {
      id: "anthropic",
      label: "Anthropic",
      configured: false,
      set_at: null,
      is_local: false,
      is_custom: false,
      base_url: "https://api.anthropic.com/v1/",
      models: [],
    },
    {
      id: "openai",
      label: "OpenAI",
      configured: true,
      set_at: "2026-12-06T00:00:00Z",
      is_local: false,
      is_custom: false,
      base_url: "https://api.openai.com/v1",
      models: [],
    },
  ],
};

describe("ProviderKeysDialog", () => {
  beforeEach(() => {
    api.saveProviderKey.mockReset().mockResolvedValue({
      provider_id: "anthropic",
      configured: true,
      set_at: "2026-12-06T00:00:00Z",
    });
    api.deleteProviderKey.mockReset().mockResolvedValue({
      provider_id: "openai",
      configured: false,
      set_at: null,
    });
    api.updateModelPreferences.mockReset().mockResolvedValue(CATALOG);
  });

  it("saves and clears a provider key, deletes an existing key, and passes axe", async () => {
    const onCatalogChange = vi.fn();
    const { container } = render(
      <ProviderKeysDialog
        open
        onOpenChange={vi.fn()}
        catalog={CATALOG}
        onCatalogChange={onCatalogChange}
      />,
    );

    const results = await axe(container);
    expect(results.violations).toEqual([]);

    const input = screen.getByLabelText("Anthropic API key") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "sk-ant-test-key" } });
    const saveButtons = screen.getAllByRole("button", { name: /^Save$/i });
    fireEvent.click(saveButtons[0]!);

    await waitFor(() => expect(api.saveProviderKey).toHaveBeenCalledWith("anthropic", "sk-ant-test-key"));
    expect(input.value).toBe("");
    expect(onCatalogChange).toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /Remove OpenAI API key/i }));
    await waitFor(() => expect(api.deleteProviderKey).toHaveBeenCalledWith("openai"));
  });

  it("saves bare-bones custom provider fields", async () => {
    render(
      <ProviderKeysDialog
        open
        onOpenChange={vi.fn()}
        catalog={CATALOG}
        onCatalogChange={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText("Base URL"), {
      target: { value: "https://custom.example.com/v1" },
    });
    fireEvent.change(screen.getByLabelText("Model name"), {
      target: { value: "custom-70b" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save custom provider/i }));

    await waitFor(() =>
      expect(api.updateModelPreferences).toHaveBeenCalledWith({
        custom_provider: {
          base_url: "https://custom.example.com/v1",
          model: "custom-70b",
          label: "Custom",
        },
      }),
    );
  });
});
