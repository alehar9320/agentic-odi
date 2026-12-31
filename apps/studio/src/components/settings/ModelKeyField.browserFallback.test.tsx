import "fake-indexeddb/auto";

import { fireEvent, render, screen } from "@testing-library/react";
import { deleteDB } from "idb";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { StudioApiError, fetchModelKeyStatus, saveModelKey } from "../../api/studioApi";
import {
  BrowserSecretStore,
  openBrowserSecretStore,
  resetBrowserSecretStoreForTests,
} from "../../bff/secrets";
import { DB_NAME } from "../../bff/store/migrations";
import { ModelKeyField } from "./sections/ModelKeyField";

// The sidecar's two calls are the seam: each test says whether it is absent or refusing.
vi.mock("../../api/studioApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/studioApi")>()),
  fetchModelKeyStatus: vi.fn(),
  saveModelKey: vi.fn(),
}));

/** How a browser reports a sidecar that is not there. */
function unreachable(): TypeError {
  return new TypeError("sidecar unreachable");
}

/** How a sidecar that is there reports a refusal. */
function refused(): StudioApiError {
  return new StudioApiError(
    { code: "unauthorized", message: "You're not authorized.", retryable: false },
    401,
    true,
  );
}

beforeEach(async () => {
  await resetBrowserSecretStoreForTests();
  await deleteDB(DB_NAME);
  vi.mocked(fetchModelKeyStatus).mockReset().mockRejectedValue(unreachable());
  vi.mocked(saveModelKey).mockReset().mockRejectedValue(unreachable());
});

describe("ModelKeyField without a sidecar", () => {
  it("keeps the key in the browser and explains what that protects", async () => {
    render(<ModelKeyField />);

    expect(await screen.findByText(/Stored encrypted in this browser/i)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-test" } });
    fireEvent.click(screen.getByRole("button", { name: /save key/i }));

    expect(await screen.findByText(/key set/i)).toBeInTheDocument();
    const store = await openBrowserSecretStore();
    expect(await store.get("model-key")).toBe("sk-test");
  });

  it("remembers the key on this device when the box is ticked", async () => {
    render(<ModelKeyField />);
    await screen.findByText(/Stored encrypted in this browser/i);

    // The box is part of the save, so ticking it and saving is one decision:
    // a fresh store standing in for the next page load must find the key.
    fireEvent.click(screen.getByLabelText("Remember on this device"));
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-remembered" } });
    fireEvent.click(screen.getByRole("button", { name: /save key/i }));

    expect(await screen.findByRole("button", { name: /replace key/i })).toBeInTheDocument();

    const reloaded = await BrowserSecretStore.open();
    expect(await reloaded.get("model-key")).toBe("sk-remembered");
    reloaded.close();
  });

  it("drops the persisted key when Remember is unchecked without entering a replacement", async () => {
    render(<ModelKeyField />);
    await screen.findByText(/Stored encrypted in this browser/i);

    fireEvent.click(screen.getByLabelText("Remember on this device"));
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-remembered" } });
    fireEvent.click(screen.getByRole("button", { name: /save key/i }));

    const replace = await screen.findByRole("button", { name: /replace key/i });
    fireEvent.click(replace);

    const checkbox = screen.getByLabelText("Remember on this device") as HTMLInputElement;
    expect(checkbox.checked).toBe(true);
    fireEvent.click(checkbox);
    expect(checkbox.checked).toBe(false);

    // Wait for the toggle write to settle (Save key is re-enabled once settled).
    await vi.waitFor(() => {
      expect(screen.getByRole("button", { name: /save key/i })).not.toBeDisabled();
    });

    // Session value stays available, while a fresh store (simulating reload)
    // no longer sees the forgotten key.
    const current = await openBrowserSecretStore();
    expect(await current.get("model-key")).toBe("sk-remembered");
    const reloaded = await BrowserSecretStore.open();
    expect(await reloaded.get("model-key")).toBeNull();
    reloaded.close();
  });

  it("disables Save key while a Remember toggle write is in flight so K2 is never overwritten by K1", async () => {
    render(<ModelKeyField />);
    await screen.findByText(/Stored encrypted in this browser/i);

    // Save session-only key K1 first.
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-k1" } });
    fireEvent.click(screen.getByRole("button", { name: /save key/i }));
    fireEvent.click(await screen.findByRole("button", { name: /replace key/i }));

    const store = await openBrowserSecretStore();
    let releaseToggle!: () => void;
    const toggleGate = new Promise<void>((resolve) => {
      releaseToggle = resolve;
    });
    const originalSet = store.set.bind(store);
    const setSpy = vi.spyOn(store, "set").mockImplementationOnce(async (...args) => {
      await toggleGate;
      return originalSet(...args);
    });

    // Toggling Remember starts a background write of K1.
    fireEvent.click(screen.getByLabelText("Remember on this device"));
    await vi.waitFor(() => {
      expect(screen.getByRole("button", { name: /saving/i })).toBeDisabled();
    });

    // While the toggle write is pending, Save key stays disabled.
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-k2" } });
    expect(screen.getByRole("button", { name: /saving/i })).toBeDisabled();

    releaseToggle();
    await vi.waitFor(() => {
      expect(screen.getByRole("button", { name: /save key/i })).not.toBeDisabled();
    });

    fireEvent.click(screen.getByRole("button", { name: /save key/i }));
    expect(await screen.findByRole("button", { name: /replace key/i })).toBeInTheDocument();

    const reloaded = await BrowserSecretStore.open();
    expect(await reloaded.get("model-key")).toBe("sk-k2");
    reloaded.close();
    setSpy.mockRestore();
  });
});

describe("ModelKeyField with a sidecar that answers", () => {
  it("reports the refusal instead of moving the key into the browser", async () => {
    vi.mocked(fetchModelKeyStatus).mockRejectedValueOnce(refused());

    render(<ModelKeyField />);

    expect(await screen.findByRole("alert")).toHaveTextContent("You're not authorized.");
    expect(screen.queryByText(/Stored encrypted in this browser/i)).not.toBeInTheDocument();
  });
});
