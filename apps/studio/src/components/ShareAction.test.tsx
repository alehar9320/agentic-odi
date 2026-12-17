import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { decodeSnapshot } from "../lib/shareSnapshot";
import type { CanvasState } from "../types";
import { ShareAction } from "./ShareAction";

const createShareLink = vi.hoisted(() => vi.fn());
const downloadFile = vi.hoisted(() => vi.fn());

vi.mock("../api/studioApi", () => ({
  createShareLink,
}));

vi.mock("../lib/download", () => ({
  downloadFile,
}));

const harness = vi.hoisted(() => ({
  state: {
    canvasState: { kind: "ready", data: null } as unknown as CanvasState,
    sidecarReachable: true as boolean | null,
    settings: { mcp_url: "http://localhost:8000/mcp" },
  },
}));

// The canvas slice hooks (#1089) read the same mocked studio, so a component
// that migrated to `useCanvasState` sees the canvas its test already sets up.
vi.mock("../state/canvas/CanvasContext", async () => {
  const { useStudio } = await import("../state/StudioContext");
  const useCanvasState = () => {
    const studio = useStudio() as unknown as Record<string, unknown>;
    const canvasState = studio.canvasState as { data?: unknown } | undefined;
    const canvas = studio.canvas ?? canvasState?.data ?? null;
    return {
      canvas,
      canvasLoading: studio.canvasLoading === true,
      canvasCached: studio.canvasCached === true,
      canvasState: canvasState ?? { kind: "ready", data: canvas },
      canvasError: studio.canvasError ?? null,
    };
  };
  const useCanvasActions = () => useStudio();
  return { useCanvasState, useCanvasActions };
});

vi.mock("../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

const READY_CANVAS = {
  kind: "ready",
  data: {
    jobs: [{ id: "JOB-1", name: "Deploy Service" }],
    steps: [],
    outcomes: [
      {
        id: "O-101",
        statement: "Minimize time spent syncing secrets",
        importance: 9,
        satisfaction: 2,
        opportunity_score: 16,
      },
    ],
    evidence: [
      {
        id: "EV-1",
        name: "Interview 1",
        content: "Customer quote that stays private by default.",
      },
    ],
    source: "local" as const,
  },
} as unknown as CanvasState;

let writeText: ReturnType<typeof vi.fn>;

function stubClipboard(): void {
  writeText = vi.fn(async () => {});
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  createShareLink.mockReset();
  downloadFile.mockReset();
});

beforeEach(() => {
  harness.state.canvasState = READY_CANVAS;
  harness.state.sidecarReachable = true;
});

describe("ShareAction", () => {
  it("offers a share control and mints a landscape link for the chosen duration", async () => {
    createShareLink.mockResolvedValue({
      id: "share-1",
      token: "odi_sh_abc",
      url: "http://127.0.0.1:8100/s/odi_sh_abc",
      expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
      shareable: true,
    });

    render(<ShareAction />);
    fireEvent.click(screen.getByRole("button", { name: /share/i }));

    fireEvent.change(screen.getByLabelText(/expires/i), { target: { value: "30" } });
    fireEvent.click(screen.getByRole("button", { name: /create link/i }));

    await waitFor(() =>
      expect(createShareLink).toHaveBeenCalledWith({ kind: "landscape", expires_in_days: 30 }),
    );
    expect(await screen.findByLabelText(/shareable link/i)).toBeInTheDocument();
  });

  it("builds a URL-fragment snapshot and never calls createShareLink when sidecar is unreachable", async () => {
    stubClipboard();
    harness.state.sidecarReachable = false;

    render(<ShareAction />);
    fireEvent.click(screen.getByRole("button", { name: /share/i }));

    expect(
      await screen.findByText(/Anyone with the link can read this copy\. It won't update when you edit\./i),
    ).toBeInTheDocument();

    const input = (await screen.findByLabelText(/shareable link/i)) as HTMLInputElement;
    expect(input.value).toContain("/shared#s=v1.");
    expect(createShareLink).not.toHaveBeenCalled();

    await waitFor(() => expect(writeText).toHaveBeenCalledWith(input.value));

    const fragment = input.value.split("#s=")[1];
    const decoded = await decodeSnapshot(fragment);
    expect(decoded?.outcomes).toHaveLength(1);
    expect(decoded?.evidence).toBeUndefined();
  });

  it("uses snapshot mode without calling createShareLink for a browser-source canvas", async () => {
    stubClipboard();
    harness.state.sidecarReachable = null;
    harness.state.canvasState = {
      kind: "ready",
      data: {
        ...READY_CANVAS.data!,
        source: "browser",
      },
    } as unknown as CanvasState;

    render(<ShareAction />);
    fireEvent.click(screen.getByRole("button", { name: /share/i }));

    const input = (await screen.findByLabelText(/shareable link/i)) as HTMLInputElement;
    expect(input.value).toContain("/shared#s=v1.");
    expect(createShareLink).not.toHaveBeenCalled();

    const optIn = screen.getByLabelText(/include evidence quotes/i);
    fireEvent.click(optIn);
    await waitFor(async () => {
      const updatedFragment = (
        screen.getByLabelText(/shareable link/i) as HTMLInputElement
      ).value.split("#s=")[1];
      const decoded = await decodeSnapshot(updatedFragment);
      expect(decoded?.evidence).toHaveLength(1);
    });
  });

  it("offers Download as file instead of a link when the snapshot exceeds MAX_FRAGMENT", async () => {
    harness.state.sidecarReachable = false;
    let seed = 7;
    const noise = (length: number) => {
      let text = "";
      for (let i = 0; i < length; i += 1) {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        text += String.fromCharCode(33 + (seed % 90));
      }
      return text;
    };
    harness.state.canvasState = {
      kind: "ready",
      data: {
        jobs: [{ id: "JOB-1", name: "Deploy Service" }],
        steps: [],
        outcomes: Array.from({ length: 400 }, (_, index) => ({
          id: `O-${index}`,
          statement: noise(60),
          importance: 8,
          satisfaction: 3,
          opportunity_score: 13,
        })),
        source: "browser",
      },
    } as unknown as CanvasState;

    render(<ShareAction />);
    fireEvent.click(screen.getByRole("button", { name: /share/i }));

    const downloadBtn = await screen.findByRole("button", { name: /download as file/i });
    expect(screen.queryByLabelText(/shareable link/i)).toBeNull();
    expect(createShareLink).not.toHaveBeenCalled();

    fireEvent.click(downloadBtn);
    expect(downloadFile).toHaveBeenCalledWith(
      expect.stringContaining("<!doctype html>"),
      expect.stringMatching(/^agentic-odi-landscape-\d{4}-\d{2}-\d{2}\.html$/),
      "text/html;charset=utf-8",
    );
  });

  it("disables sharing when the canvas holds nothing", () => {
    harness.state.canvasState = {
      kind: "empty",
      data: { jobs: [], steps: [], outcomes: [], source: "local" },
    } as unknown as CanvasState;

    render(<ShareAction />);

    expect(screen.getByRole("button", { name: /share/i })).toBeDisabled();
    expect(screen.getByText(/nothing to share yet/i)).toBeInTheDocument();
  });
});
