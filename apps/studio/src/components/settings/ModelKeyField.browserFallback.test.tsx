import "fake-indexeddb/auto";

import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { openBrowserSecretStore } from "../../bff/secrets";
import { ModelKeyField } from "./sections/ModelKeyField";

// No sidecar: both calls fail, so the field must fall back to the browser store.
vi.mock("../../api/studioApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/studioApi")>()),
  fetchModelKeyStatus: vi.fn().mockRejectedValue(new Error("sidecar unreachable")),
  saveModelKey: vi.fn().mockRejectedValue(new Error("sidecar unreachable")),
}));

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
});
