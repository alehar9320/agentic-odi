import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SETTINGS_KEY, SettingsProvider, useSettings } from "./SettingsContext";

/** A `matchMedia` that can be asked to change, as an operating system does at sunset. */
type Live = {
  matches: boolean;
  listeners: Set<() => void>;
  set: (next: boolean) => void;
};

function stubLiveMatchMedia(matches: boolean): Live {
  const live: Live = {
    matches,
    listeners: new Set(),
    set: (next) => {
      live.matches = next;
    },
  };
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      get matches() {
        return query.includes("prefers-color-scheme: light") ? live.matches : false;
      },
      media: query,
      onchange: null,
      addEventListener: (_event: string, listener: () => void) => {
        live.listeners.add(listener);
      },
      removeEventListener: (_event: string, listener: () => void) => {
        live.listeners.delete(listener);
      },
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  );
  return live;
}

function Probe() {
  const { settings, theme } = useSettings();
  return (
    <>
      <span data-testid="theme">{theme}</span>
      <span data-testid="stored">{settings.theme ?? "none"}</span>
    </>
  );
}

function renderProbe() {
  return render(
    <SettingsProvider>
      <Probe />
    </SettingsProvider>,
  );
}

describe("SettingsProvider theme", () => {
  const original = window.matchMedia;

  beforeEach(() => {
    localStorage.clear();
    document.documentElement.className = "";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      writable: true,
      value: original,
    });
    document.documentElement.className = "";
  });

  it("follows the operating system, without a reload, when asked to", () => {
    const live = stubLiveMatchMedia(false);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ theme: "system" }));

    renderProbe();
    expect(screen.getByTestId("theme")).toHaveTextContent("dark");
    expect(document.documentElement.classList.contains("theme-dark")).toBe(true);

    act(() => {
      live.set(true);
      for (const listener of live.listeners) {
        listener();
      }
    });

    expect(screen.getByTestId("theme")).toHaveTextContent("light");
    expect(document.documentElement.classList.contains("theme-light")).toBe(true);
    expect(document.documentElement.style.colorScheme).toBe("light");
    // The choice is not overwritten by what the system happens to be showing.
    expect(screen.getByTestId("stored")).toHaveTextContent("system");
  });

  it("stays put when the reader pinned a palette", () => {
    const live = stubLiveMatchMedia(false);
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({ theme: "light" }));

    renderProbe();
    expect(screen.getByTestId("theme")).toHaveTextContent("light");

    act(() => {
      live.set(true);
      for (const listener of live.listeners) {
        listener();
      }
    });

    expect(screen.getByTestId("theme")).toHaveTextContent("light");
  });
});
