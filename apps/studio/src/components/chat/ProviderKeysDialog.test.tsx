import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { axe } from "vitest-axe";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ModelCatalog } from "../../types";
import themeCss from "../../styles/theme.css?raw";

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

  it("saves and clears a provider key, deletes an existing key, and passes axe on the rendered dialog", async () => {
    const onCatalogChange = vi.fn();
    render(
      <ProviderKeysDialog
        open
        onOpenChange={vi.fn()}
        catalog={CATALOG}
        onCatalogChange={onCatalogChange}
      />,
    );

    const results = await axe(screen.getByRole("dialog"));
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

  it("saves custom endpoint and key atomically, loads arrived catalog, and deletes custom key", async () => {
    const { rerender } = render(
      <ProviderKeysDialog
        open
        onOpenChange={vi.fn()}
        catalog={null}
        onCatalogChange={vi.fn()}
      />,
    );

    const customCatalog: ModelCatalog = {
      ...CATALOG,
      providers: [
        ...CATALOG.providers,
        {
          id: "custom",
          label: "Custom",
          configured: true,
          key_configured: true,
          set_at: "2026-12-06T00:00:00Z",
          is_local: false,
          is_custom: true,
          base_url: "https://existing.example.com/v1",
          models: [
            {
              id: "existing-model",
              full_id: "custom:existing-model",
              name: "existing-model",
              description: "Custom",
              is_default: true,
            },
          ],
        },
      ],
    };

    rerender(
      <ProviderKeysDialog
        open
        onOpenChange={vi.fn()}
        catalog={customCatalog}
        onCatalogChange={vi.fn()}
      />,
    );

    expect((screen.getByLabelText("Base URL") as HTMLInputElement).value).toBe(
      "https://existing.example.com/v1",
    );
    expect((screen.getByLabelText("Model name") as HTMLInputElement).value).toBe(
      "existing-model",
    );

    fireEvent.change(screen.getByLabelText("Base URL"), {
      target: { value: "https://custom.example.com/v1" },
    });
    fireEvent.change(screen.getByLabelText("Model name"), {
      target: { value: "custom-70b" },
    });
    fireEvent.change(screen.getByLabelText("API key (optional)"), {
      target: { value: "sk-custom-atomic" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Save custom provider/i }));

    await waitFor(() =>
      expect(api.updateModelPreferences).toHaveBeenCalledWith({
        custom_provider: {
          base_url: "https://custom.example.com/v1",
          model: "custom-70b",
          label: "Custom",
        },
        custom_api_key: "sk-custom-atomic",
      }),
    );
    expect(api.saveProviderKey).not.toHaveBeenCalledWith("custom", expect.anything());

    fireEvent.click(screen.getByRole("button", { name: /Remove Custom API key/i }));
    await waitFor(() => expect(api.deleteProviderKey).toHaveBeenCalledWith("custom"));
  });

  it("disables priority buttons while saving so rapid clicks serialize", async () => {
    let resolvePriority!: (value: ModelCatalog) => void;
    api.updateModelPreferences.mockImplementation(
      () =>
        new Promise<ModelCatalog>((resolve) => {
          resolvePriority = resolve;
        }),
    );

    render(
      <ProviderKeysDialog
        open
        onOpenChange={vi.fn()}
        catalog={CATALOG}
        onCatalogChange={vi.fn()}
      />,
    );

    const moveDown = screen.getByRole("button", { name: /Move Anthropic down in Auto priority/i });
    fireEvent.click(moveDown);
    expect(moveDown).toBeDisabled();
    fireEvent.click(moveDown);
    expect(api.updateModelPreferences).toHaveBeenCalledTimes(1);

    resolvePriority(CATALOG);
    await waitFor(() => expect(moveDown).not.toBeDisabled());
  });
});

describe("ProviderKeysDialog mobile layout (#1803)", () => {
  const marker = "/* Settings, Customize, and provider-key rows on narrow screens (#1803).";

  function blockFrom(css: string, selector: string): string {
    const start = css.indexOf(selector);
    expect(start, `missing ${selector}`).toBeGreaterThanOrEqual(0);
    const open = css.indexOf("{", start);
    return css.slice(open + 1, css.indexOf("}", open));
  }

  it("wraps provider key rows and gives their actions 44px targets on touch", () => {
    const mobileBlock = themeCss.slice(themeCss.indexOf(marker));
    expect(mobileBlock).toContain("@media (max-width: 1023px), (pointer: coarse)");

    const row = blockFrom(mobileBlock, ".provider-keys-dialog .field__row {");
    expect(row).toContain("flex-wrap: wrap;");
    expect(row).toContain("gap: 8px;");

    const action = blockFrom(mobileBlock, ".provider-keys-dialog .field__row .quiet-action {");
    expect(action).toContain("min-height: 44px;");
    expect(action).toContain("min-width: 44px;");
  });

  it("stacks the key input above its actions on phones", () => {
    const mobileBlock = themeCss.slice(themeCss.indexOf(marker));
    expect(mobileBlock).toContain("@media (max-width: 640px)");

    const input = blockFrom(mobileBlock, ".provider-keys-dialog .field__row .input {");
    expect(input).toContain("flex: 1 1 100%;");
  });
});
