import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { UNSCORED_LABEL } from "../../lib/odi";
import type { CanvasData } from "../../types";
import { RecordsPanel } from "./RecordsPanel";

let mockCanvas: CanvasData | null = null;

// The canvas slice hooks (#1089) read the same mocked studio, so a component
// that migrated to `useCanvasState` sees the canvas its test already sets up.
vi.mock("../../state/canvas/CanvasContext", async () => {
  const { useStudio } = await import("../../state/StudioContext");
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

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => ({ canvas: mockCanvas }),
}));

function canvas(overrides: Partial<CanvasData> = {}): CanvasData {
  return { jobs: [], steps: [], outcomes: [], source: "local", ...overrides };
}

describe("RecordsPanel export", () => {
  let createObjectURL: ReturnType<typeof vi.fn>;
  let revokeObjectURL: ReturnType<typeof vi.fn>;
  let click: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    createObjectURL = vi.fn(() => "blob:records");
    revokeObjectURL = vi.fn();
    Object.defineProperty(window, "URL", {
      value: { ...window.URL, createObjectURL, revokeObjectURL },
      configurable: true,
    });
    click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("refuses to export a store that holds nothing", () => {
    mockCanvas = canvas();
    render(<RecordsPanel />);
    expect(screen.getByRole("button", { name: /export csv/i })).toBeDisabled();
  });

  // The file a person opens in a spreadsheet, asserted from the bytes the button hands over.
  it("downloads the lens as CSV named records.csv", async () => {
    mockCanvas = canvas({
      jobs: [{ id: "J-1", name: "Activation" }],
      outcomes: [{ id: "O-1", job_id: "J-1", importance: 8, satisfaction: 4 }],
    });
    render(<RecordsPanel />);

    fireEvent.click(screen.getByRole("button", { name: /export csv/i }));

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    expect(blob.type).toBe("text/csv;charset=utf-8");
    expect(await blob.text()).toBe(
      `Name,Description,Id\r\nJobs\r\nActivation,—,J-1\r\nDesired outcomes\r\n—,8,4,${UNSCORED_LABEL},J-1,O-1`,
    );
    const anchor = click.mock.contexts[0] as HTMLAnchorElement;
    expect(anchor.download).toBe("records.csv");
    expect(anchor.href).toBe("blob:records");
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith("blob:records"));
  });
});

describe("RecordsPanel filter chip", () => {
  it("names the parent, keeps its raw id in the title, and never prints the id", () => {
    mockCanvas = canvas({
      jobs: [{ id: "J-1", name: "Activation" }],
      steps: [{ id: "S-1", job_id: "J-1", name: "Configure", order: 1 }],
    });
    render(<RecordsPanel />);

    fireEvent.click(within(screen.getByRole("row", { name: /Configure/ })).getByRole("button"));
    fireEvent.click(screen.getByRole("button", { name: /Jobs Activation/ }));

    const chip = screen.getByText("Activation", { selector: ".records__filter-label" });
    expect(chip).toHaveAttribute("title", "J-1");
    expect(screen.queryByText("J-1", { selector: ".records__filter-label" })).toBeNull();
    expect(screen.getByRole("button", { name: /clear filter/i })).toHaveAttribute(
      "aria-label",
      "Clear filter J-1",
    );
  });
});
