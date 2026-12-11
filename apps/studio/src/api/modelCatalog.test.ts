import { describe, expect, it, vi } from "vitest";

import { EMPTY_CONFIG, SETTINGS_KEY } from "../state/settings/SettingsContext";
import {
  deleteProviderKey,
  fetchModelCatalog,
  saveProviderKey,
  updateModelPreferences,
} from "./studioApi";

describe("modelCatalog API & settings", () => {
  it("defaults EMPTY_CONFIG.model_selection to auto and never stores keys", () => {
    expect(EMPTY_CONFIG.model_selection).toBe("auto");
    expect(localStorage.getItem(SETTINGS_KEY)).toBeNull();
  });

  it("calls the model catalog, preferences, and provider key endpoints", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await fetchModelCatalog();
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringContaining("/api/models/catalog"),
      expect.anything(),
    );

    await updateModelPreferences({ selection: "openai:gpt-5" });
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringContaining("/api/models/preferences"),
      expect.objectContaining({ method: "PUT" }),
    );

    await saveProviderKey("anthropic", "sk-ant-123");
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringContaining("/api/providers/anthropic/key"),
      expect.objectContaining({ method: "PUT" }),
    );

    await deleteProviderKey("anthropic");
    expect(fetchMock).toHaveBeenLastCalledWith(
      expect.stringContaining("/api/providers/anthropic/key"),
      expect.objectContaining({ method: "DELETE" }),
    );

    vi.unstubAllGlobals();
  });
});
