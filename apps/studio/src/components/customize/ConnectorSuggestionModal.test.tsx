import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ConnectorSuggestionModal } from "./ConnectorSuggestionModal";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { useStudio, type StudioContextValue } from "../../state/StudioContext";
import type { MarketplaceListing } from "../../types";

const LISTING: MarketplaceListing = {
  id: "io.github.acme/gong",
  name: "gong",
  title: "Gong",
  summary: "Call recordings and transcripts.",
  version: "1.0.0",
  url: "https://gong.example/mcp",
  source: "official",
  area: "voice-of-customer",
  repository: null,
  docs: null,
  env_vars: ["GONG_TOKEN"],
  missing_env_vars: [],
  headers: {},
  auth: "none",
  installable: true,
  verified: true,
  pull_count: 0,
  is_recommended: false,
  unavailable_reason: null,
  connector_name: "gong",
};

const stubContext = (overrides: Record<string, unknown> = {}) =>
  ({
    connectorSuggestion: null,
    dismissConnectorSuggestion: vi.fn(),
    openCustomize: vi.fn(),
    installFromMarketplace: vi.fn().mockResolvedValue(true),
    ...overrides,
  }) as unknown as StudioContextValue;

describe("ConnectorSuggestionModal", () => {
  it("renders nothing when there is no suggestion", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());

    const { container } = render(<ConnectorSuggestionModal />);

    expect(container).toBeEmptyDOMElement();
  });

  it("offers the agent's suggestion and installs it", async () => {
    const install = vi.fn().mockResolvedValue(true);
    const dismiss = vi.fn();
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        connectorSuggestion: { id: "gong", listing: LISTING, reason: "agent" },
        installFromMarketplace: install,
        dismissConnectorSuggestion: dismiss,
      }),
    );

    render(<ConnectorSuggestionModal />);
    fireEvent.click(screen.getByRole("button", { name: "Add it" }));

    await waitFor(() => expect(install).toHaveBeenCalledWith(LISTING));
    expect(dismiss).toHaveBeenCalledWith("gong");
  });

  it("nudges a thin studio with its first pick", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        connectorSuggestion: { id: LISTING.id, listing: LISTING, reason: "empty" },
      }),
    );

    render(<ConnectorSuggestionModal />);

    expect(screen.getByText("Give the studio something to read")).toBeInTheDocument();
  });

  it("does not offer Add it when a required env var is missing", () => {
    const unready = { ...LISTING, missing_env_vars: ["GONG_TOKEN"], env_vars: ["GONG_TOKEN"] };
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        connectorSuggestion: { id: "gong", listing: unready, reason: "agent" },
      }),
    );

    render(<ConnectorSuggestionModal />);

    expect(screen.queryByRole("button", { name: "Add it" })).not.toBeInTheDocument();
    const creds = screen.getByText((_content, element) =>
      element!.classList.contains("suggestion-modal__creds"),
    );
    expect(creds.textContent).toBe(
      "Set GONG_TOKEN in the environment where the Studio's local service runs before the studio can use it.",
    );
  });

  it("offers Add it when the listing has no missing env vars", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        connectorSuggestion: { id: "gong", listing: LISTING, reason: "agent" },
      }),
    );

    render(<ConnectorSuggestionModal />);

    expect(screen.getByRole("button", { name: "Add it" })).toBeInTheDocument();
  });

  it("browses all when the suggestion has no listing to install", () => {
    const openCustomize = vi.fn();
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        connectorSuggestion: { id: "gong", listing: null, reason: "agent" },
        openCustomize,
      }),
    );

    render(<ConnectorSuggestionModal />);
    fireEvent.click(screen.getByRole("button", { name: "Browse all" }));

    expect(openCustomize).toHaveBeenCalledWith({ query: "gong" });
  });

  it("takes its accessible name from the suggestion's own title", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        connectorSuggestion: { id: "gong", listing: LISTING, reason: "agent" },
      }),
    );

    render(<ConnectorSuggestionModal />);

    expect(
      screen.getByRole("dialog", { name: "Connect a suggested system" }),
    ).toBeInTheDocument();
  });

  it("closes when Escape is pressed", () => {
    const dismissSuggestion = vi.fn();
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        connectorSuggestion: { id: "gong", listing: LISTING, reason: "agent" },
        dismissConnectorSuggestion: dismissSuggestion,
      }),
    );

    render(<ConnectorSuggestionModal />);
    fireEvent.keyDown(document, { key: "Escape" });

    expect(dismissSuggestion).toHaveBeenCalledOnce();
    expect(dismissSuggestion).toHaveBeenCalledWith("gong");
  });

  it("dismisses for good when the user says not now", () => {
    const dismissSuggestion = vi.fn();
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        connectorSuggestion: { id: "gong", listing: LISTING, reason: "agent" },
        dismissConnectorSuggestion: dismissSuggestion,
      }),
    );

    render(<ConnectorSuggestionModal />);
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));

    expect(dismissSuggestion).toHaveBeenCalledWith("gong");
  });
});
