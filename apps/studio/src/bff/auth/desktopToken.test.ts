import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { seedDesktopToken } from "./desktopToken";

vi.mock("../../bridge/desktopBridge", () => ({
  isTauri: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

import { isTauri } from "../../bridge/desktopBridge";
import { invoke } from "@tauri-apps/api/core";

const STUDIO_TOKEN_KEY = "studio.token";

describe("seedDesktopToken", () => {
  beforeEach(() => {
    localStorage.clear();
    vi.mocked(isTauri).mockReset();
    vi.mocked(invoke).mockReset();
  });

  afterEach(() => {
    localStorage.clear();
  });

  it("does nothing outside Tauri", async () => {
    vi.mocked(isTauri).mockReturnValue(false);
    await seedDesktopToken();
    expect(invoke).not.toHaveBeenCalled();
    expect(localStorage.getItem(STUDIO_TOKEN_KEY)).toBeNull();
  });

  it("seeds the token when Tauri has none stored", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockResolvedValue("tok");
    await seedDesktopToken();
    expect(invoke).toHaveBeenCalledWith("studio_token");
    expect(localStorage.getItem(STUDIO_TOKEN_KEY)).toBe("tok");
  });

  it("does not invoke when a token is already stored", async () => {
    localStorage.setItem(STUDIO_TOKEN_KEY, "existing");
    vi.mocked(isTauri).mockReturnValue(true);
    await seedDesktopToken();
    expect(invoke).not.toHaveBeenCalled();
    expect(localStorage.getItem(STUDIO_TOKEN_KEY)).toBe("existing");
  });

  it("swallows invoke errors and leaves storage untouched", async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(invoke).mockRejectedValue(new Error("boom"));
    await expect(seedDesktopToken()).resolves.toBeUndefined();
    expect(localStorage.getItem(STUDIO_TOKEN_KEY)).toBeNull();
  });
});