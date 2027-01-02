import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { CustomizePage } from "./CustomizePage";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

import { blockedReason } from "../../lib/blockedReason";
import { useStudio, type StudioContextValue } from "../../state/StudioContext";
import type { MarketplaceListing } from "../../types";

function listing(overrides: Partial<MarketplaceListing> = {}): MarketplaceListing {
  return {
    id: "io.github.acme/notion",
    name: "notion",
    title: "Notion",
    summary: "Read and write Notion pages.",
    version: "1.2.0",
    url: "https://notion.example/mcp",
    source: "official",
    area: "knowledge",
    repository: "https://github.com/acme/notion",
    docs: "https://docs.example/notion",
    env_vars: ["NOTION_TOKEN"],
    missing_env_vars: ["NOTION_TOKEN"],
    headers: {},
    auth: "oauth",
    installable: true,
    verified: true,
    pull_count: 24500,
    is_recommended: true,
    unavailable_reason: null,
    connector_name: "notion",
    ...overrides,
  };
}

const stubContext = (overrides: Record<string, unknown> = {}) =>
  ({
    connectors: [],
    connectorsError: null,
    capabilities: [],
    refreshConnectors: vi.fn().mockResolvedValue(undefined),
    deleteConnector: vi.fn().mockResolvedValue(undefined),
    closeCustomize: vi.fn(),
    customizeTarget: null,
    marketplace: {
      listings: [listing()],
      areas: { knowledge: "Knowledge" },
      cached: false,
      types: [
        { id: "mcp", label: "MCP servers", available: true },
        { id: "a2a", label: "A2A agents", available: false, note: "coming soon" },
      ],
    },
    marketplaceError: null,
    marketplaceLoading: false,
    searchMarketplace: vi.fn().mockResolvedValue(undefined),
    featured: [listing({ id: "preset-notion", source: "preset" })],
    featuredError: null,
    refreshFeatured: vi.fn().mockResolvedValue(undefined),
    installFromMarketplace: vi.fn().mockResolvedValue(true),
    ...overrides,
  }) as unknown as StudioContextValue;

describe("CustomizePage", () => {
  it("searches on open", async () => {
    const search = vi.fn().mockResolvedValue(undefined);
    vi.mocked(useStudio).mockReturnValue(stubContext({ searchMarketplace: search }));

    render(<CustomizePage />);

    await waitFor(() => expect(search).toHaveBeenCalledWith({ q: "", area: "" }));
  });

  it("debounces typing instead of firing a request per keystroke", async () => {
    vi.useFakeTimers();
    const search = vi.fn().mockResolvedValue(undefined);
    vi.mocked(useStudio).mockReturnValue(stubContext({ searchMarketplace: search }));

    render(<CustomizePage />);
    const input = screen.getByLabelText("Search the marketplace");
    for (const value of ["l", "li", "lin"]) {
      fireEvent.change(input, { target: { value } });
    }

    expect(search).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(search).toHaveBeenCalledTimes(1);
    expect(search).toHaveBeenCalledWith({ q: "lin", area: "" });
    vi.useRealTimers();
  });

  it("opens on the query a suggestion sent it", async () => {
    const search = vi.fn().mockResolvedValue(undefined);
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ searchMarketplace: search, customizeTarget: { query: "notion" } }),
    );

    render(<CustomizePage />);

    expect(screen.getByLabelText("Search the marketplace")).toHaveValue("notion");
    await waitFor(() => expect(search).toHaveBeenCalledWith({ q: "notion", area: "" }));
  });

  it("filters by capability area", async () => {
    const search = vi.fn().mockResolvedValue(undefined);
    vi.mocked(useStudio).mockReturnValue(stubContext({ searchMarketplace: search }));

    render(<CustomizePage />);
    fireEvent.click(screen.getByRole("button", { name: "Knowledge" }));

    await waitFor(() => expect(search).toHaveBeenLastCalledWith({ q: "", area: "knowledge" }));
  });

  it("installs a listing by its marketplace id", async () => {
    const install = vi.fn().mockResolvedValue(true);
    const pick = listing({ id: "preset-notion", source: "preset" });
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ installFromMarketplace: install, featured: [pick] }),
    );

    render(<CustomizePage />);
    const buttons = screen.getAllByRole("button", { name: "Add" });
    fireEvent.click(buttons[0]);

    await waitFor(() => expect(install).toHaveBeenCalledWith(pick));
  });

  it("renders an unsafe listing docs URL as text, never a link", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        marketplace: {
          listings: [
            listing({
              id: "io.github.acme/jira",
              name: "jira",
              title: "Jira",
              connector_name: "jira",
              docs: "javascript:alert(1)",
            }),
          ],
          areas: {},
          cached: false,
          types: [],
        },
      }),
    );

    const { container } = render(<CustomizePage />);

    expect(container.querySelector('a[href^="javascript:"]')).toBeNull();
    expect(container.querySelector("span.connector-card__link")).toHaveTextContent("Docs");
  });

  it("shows no Docker badge on an unverified editor's pick", async () => {
    // The default fixture's marketplace listing is verified, so exactly one
    // badge (that card's) may render; the unverified preset adds none.
    const pick = listing({
      id: "preset-acme",
      name: "acme",
      title: "Acme",
      connector_name: "acme",
      source: "preset",
      verified: false,
    });
    vi.mocked(useStudio).mockReturnValue(stubContext({ featured: [pick] }));

    render(<CustomizePage />);

    await waitFor(() => expect(screen.getAllByRole("button", { name: "Add" }).length).toBeGreaterThan(0));
    expect(screen.getAllByTitle("Reviewed by Docker")).toHaveLength(1);
    expect(screen.getByText("editor's pick")).toBeTruthy();
  });

  it("shows an installed connector as added instead of installable", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({ connectors: [{ name: "notion", kind: "mcp", enabled: true }] }),
    );

    render(<CustomizePage />);

    expect(screen.getAllByText("Added").length).toBeGreaterThan(0);
  });

  it("states the environment variable a listing needs", () => {
    // Clear featured so the marketplace notion card is not deduped away.
    vi.mocked(useStudio).mockReturnValue(stubContext({ featured: [] }));

    render(<CustomizePage />);

    const creds = screen.getByText((_content, element) =>
      element!.classList.contains("connector-card__creds"),
    );
    expect(creds.textContent).toBe(
      "Needs NOTION_TOKEN in the environment where the Studio's local service runs.",
    );
    expect(screen.getByRole("button", { name: "Add" })).toBeInTheDocument();
  });

  it("offers an unavailable connection type as disabled, with the reason", () => {
    vi.mocked(useStudio).mockReturnValue(stubContext());

    render(<CustomizePage />);

    const a2a = screen.getByRole("tab", { name: /A2A agents/ });
    expect(a2a).toBeDisabled();
    expect(a2a).toHaveTextContent("coming soon");
  });

  it("moves the selected connection type with arrow keys", async () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        marketplace: {
          listings: [],
          areas: {},
          cached: false,
          types: [
            { id: "mcp", label: "MCP servers", available: true },
            { id: "a2a", label: "A2A agents", available: true },
            { id: "rest", label: "REST connectors", available: true },
          ],
        },
        capabilities: [
          {
            id: "sidecar-mcp",
            label: "Sidecar MCP",
            description: "Runs MCP servers through the sidecar.",
            status: "available",
          },
        ],
      }),
    );

    render(<CustomizePage />);

    const mcp = screen.getByRole("tab", { name: /MCP servers/i });
    const a2a = screen.getByRole("tab", { name: /A2A agents/i });
    expect(mcp).toHaveAttribute("aria-selected", "true");

    mcp.focus();
    fireEvent.keyDown(mcp, { key: "ArrowRight" });

    await waitFor(() => expect(a2a).toHaveFocus());
    expect(a2a).toHaveAttribute("aria-selected", "true");
  });

  it("explains an unreachable marketplace instead of showing nothing", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        marketplace: null,
        marketplaceError: { message: "The marketplace is unreachable.", retryable: true },
      }),
    );

    render(<CustomizePage />);

    expect(screen.getByRole("alert")).toHaveTextContent("The marketplace is unreachable.");
  });

  it("matches an installed connector whose registry name differs from its listing name", () => {
    // `com.acme/thing` installs as `thing`, so matching on the raw name would
    // leave an installed connector still offering "Add".
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        featured: [],
        connectors: [{ name: "thing", kind: "mcp", enabled: true }],
        marketplace: {
          listings: [
            listing({
              id: "official:com.acme/thing",
              name: "com.acme/thing",
              connector_name: "thing",
            }),
          ],
          areas: {},
          cached: false,
          types: [],
        },
      }),
    );

    render(<CustomizePage />);

    expect(screen.getByText("Added")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add" })).not.toBeInTheDocument();
  });

  it("says a listing cannot be installed and why", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        featured: [],
        marketplace: {
          listings: [
            listing({
              id: "io.github.acme/legacy",
              name: "legacy",
              connector_name: "legacy",
              installable: false,
              unavailable_reason: "Needs a local runtime",
            }),
          ],
          areas: {},
          cached: false,
          types: [],
        },
      }),
    );

    render(<CustomizePage />);

    expect(screen.getByText("Needs a local runtime")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Add" })).not.toBeInTheDocument();
  });
});

describe("CustomizePage blocked install", () => {
  it("explains a blocked install at the control, with one next action", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        capabilities: [
          {
            id: "sidecar-connectors",
            label: "Sidecar connectors",
            description: "Adds third-party data sources through the sidecar.",
            status: "unavailable",
            reason: "The sidecar did not answer.",
          },
        ],
      }),
    );

    render(<CustomizePage />);

    const add = screen.getAllByRole("button", { name: "Add" })[0];
    expect(add).toBeDisabled();
    const describedBy = add.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();

    const note = document.getElementById(describedBy as string);
    expect(note?.textContent).toContain("optional local-service add-on");
    expect(
      screen.getAllByRole("button", { name: "Start the local service" }).length,
    ).toBeGreaterThan(0);
  });

  it("does not explain an install block under a connector already added", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        connectors: [{ name: "notion", kind: "mcp", enabled: true }],
        capabilities: [
          {
            id: "sidecar-connectors",
            label: "Sidecar connectors",
            description: "Adds third-party data sources through the sidecar.",
            status: "unavailable",
            reason: "The sidecar did not answer.",
          },
        ],
      }),
    );

    render(<CustomizePage />);

    // The card shows "Added" and offers no Add button, so there is nothing for
    // installation guidance to explain or attach to.
    expect(screen.getAllByText("Added").length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    expect(screen.queryByText(/optional local-service add-on/)).toBeNull();
  });

  it("says nothing when the sidecar is available", () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        capabilities: [
          {
            id: "sidecar-connectors",
            label: "Sidecar connectors",
            description: "Adds third-party data sources through the sidecar.",
            status: "available",
          },
        ],
      }),
    );

    render(<CustomizePage />);

    expect(screen.getAllByRole("button", { name: "Add" })[0]).toBeEnabled();
    expect(screen.queryByText(/optional local-service add-on/)).toBeNull();
  });
});

describe("CustomizePage capability-derived tabs (#517)", () => {
  it("disables the fallback MCP tab with the shared blocked sentence when marketplace is null and sidecar-mcp is unavailable", async () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        marketplace: null,
        capabilities: [
          {
            id: "sidecar-mcp",
            label: "Sidecar MCP",
            description: "Runs MCP servers through the sidecar.",
            status: "unavailable",
          },
        ],
      }),
    );
    render(<CustomizePage />);

    const tab = await screen.findByRole("tab", { name: /MCP servers/i });
    expect(tab).toBeDisabled();
    expect(tab).toHaveTextContent(blockedReason("sidecar-mcp").sentence);
    expect(tab).toHaveAttribute("title", blockedReason("sidecar-mcp").sentence);
  });

  it("disables the MCP tab even when server marketplace.types reports available if sidecar-mcp is unavailable", async () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        marketplace: {
          listings: [],
          areas: {},
          cached: false,
          types: [
            { id: "mcp", label: "MCP servers", available: true },
            { id: "a2a", label: "A2A agents", available: false, note: "Coming soon" },
          ],
        },
        capabilities: [
          {
            id: "sidecar-mcp",
            label: "Sidecar MCP",
            description: "Runs MCP servers through the sidecar.",
            status: "unavailable",
          },
        ],
      }),
    );
    render(<CustomizePage />);

    const tab = await screen.findByRole("tab", { name: /MCP servers/i });
    expect(tab).toBeDisabled();
    expect(tab).toHaveTextContent(blockedReason("sidecar-mcp").sentence);
  });

  it("enables the MCP tab only when the sidecar capability is available", async () => {
    vi.mocked(useStudio).mockReturnValue(
      stubContext({
        marketplace: { listings: [], areas: {}, cached: false, types: undefined },
        capabilities: [
          {
            id: "sidecar-mcp",
            label: "Sidecar MCP",
            description: "Runs MCP servers through the sidecar.",
            status: "available",
          },
        ],
      }),
    );
    render(<CustomizePage />);

    const tab = await screen.findByRole("tab", { name: /MCP servers/i });
    expect(tab).not.toBeDisabled();
    expect(tab).not.toHaveTextContent(blockedReason("sidecar-mcp").sentence);
  });
});
