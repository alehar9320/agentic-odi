import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const brokenStage = vi.hoisted(() => ({ fail: true }));

const studio = vi.hoisted(() => ({
  openStageView: vi.fn(),
  closeStageView: vi.fn(),
  dockStageToRight: vi.fn(),
  sendMessage: vi.fn(async () => undefined),
  conversationId: "c1" as string | null,
  conversations: [{ id: "c1", title: "Pricing research", turn_count: 2 }],
  memory: [],
  segments: [],
  canvas: {
    jobs: [{ id: "J-1", name: "Ship" }],
    steps: [{ id: "S-1", job_id: "J-1", name: "Plan", order: 1 }],
    outcomes: [
      {
        id: "O-1",
        job_id: "J-1",
        statement: "Minimize the time it takes to ship",
        importance: 9,
        satisfaction: 3,
        opportunity_score: 15,
        evidence: "quote",
      },
    ],
    source: "seed" as const,
  },
  canvasLoading: false,
  canvasState: { kind: "ready", data: null } as unknown,
  canvasError: null,
  refreshCanvas: vi.fn(),
  settings: { base_url: "", api_key: "", model_name: "", mcp_url: "", theme: "dark" },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => studio,
}));

vi.mock("./panels", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./panels")>();
  return {
    ...actual,
    findPanel: (id: string) => {
      if (id !== "broken") {
        return actual.findPanel(id as never);
      }
      return {
        id: "broken" as never,
        label: "Broken",
        title: "Broken view",
        blurb: "A view that throws.",
        icon: null,
        render: () => {
          if (brokenStage.fail) {
            throw new Error("the stage exploded");
          }
          return <p>The stage recovered.</p>;
        },
      };
    },
  };
});

import { WorkspaceStage } from "./WorkspaceStage";

describe("WorkspaceStage", () => {
  beforeEach(() => {
    brokenStage.fail = true;
    studio.openStageView.mockClear();
    studio.closeStageView.mockClear();
    studio.dockStageToRight.mockClear();
    studio.sendMessage.mockClear();
    studio.canvasState = {
      kind: "ready",
      data: studio.canvas,
    };
  });

  it("renders the view in center stage and focuses its heading", () => {
    render(<WorkspaceStage panelId="landscape" />);

    const heading = screen.getByRole("heading", { name: /where to focus/i });
    expect(heading).toBeInTheDocument();
    expect(heading).toHaveFocus();
    expect(document.getElementById("studio-workspace-stage")).toBeInTheDocument();
  });

  it("returns to conversation when Back to conversation is clicked", () => {
    render(<WorkspaceStage panelId="landscape" />);

    fireEvent.click(screen.getByRole("button", { name: /back to conversation/i }));

    expect(studio.closeStageView).toHaveBeenCalled();
    expect(studio.sendMessage).not.toHaveBeenCalled();
  });

  it("docks to the right panel when Side-by-side is clicked", () => {
    render(<WorkspaceStage panelId="landscape" />);

    fireEvent.click(screen.getByRole("button", { name: /open side-by-side/i }));

    expect(studio.dockStageToRight).toHaveBeenCalled();
  });

  it("names the conversation and the view in the header (#324)", () => {
    render(<WorkspaceStage panelId="landscape" />);

    const crumb = screen.getByRole("navigation", { name: /where you are/i });
    expect(within(crumb).getByText("Pricing research")).toBeInTheDocument();
    expect(within(crumb).getByText("Where to focus")).toHaveAttribute("aria-current", "page");
  });

  it("lists sibling views with counts and switches in center stage", () => {
    render(<WorkspaceStage panelId="landscape" />);

    const switcher = screen.getByRole("navigation", { name: /workspace views/i });
    expect(
      within(switcher).getByRole("button", { name: /steps in the job.*1/i }),
    ).toBeInTheDocument();
    expect(within(switcher).getByRole("button", { name: /^where to focus/i })).toHaveAttribute(
      "aria-current",
      "page",
    );

    fireEvent.click(within(switcher).getByRole("button", { name: /steps in the job/i }));
    expect(studio.openStageView).toHaveBeenCalledWith("jobmap");
  });

  it("does not re-open the view that is already showing (#324)", () => {
    render(<WorkspaceStage panelId="landscape" />);

    const switcher = screen.getByRole("navigation", { name: /workspace views/i });
    fireEvent.click(within(switcher).getByRole("button", { name: /^where to focus/i }));

    expect(studio.openStageView).not.toHaveBeenCalled();
  });

  it("closes stage and sends the talk intent when footer CTA is clicked", () => {
    render(<WorkspaceStage panelId="landscape" />);

    fireEvent.click(screen.getByRole("button", { name: /ask which to chase/i }));

    expect(studio.closeStageView).toHaveBeenCalled();
    expect(studio.sendMessage).toHaveBeenCalledWith(
      expect.stringContaining("which opportunity should I chase first"),
    );
  });

  it("remembers scroll position per panelId across switches", () => {
    const { container, rerender } = render(<WorkspaceStage panelId="landscape" />);
    const body = container.querySelector(".workspace-stage__body") as HTMLElement;
    body.scrollTop = 180;
    fireEvent.scroll(body);

    rerender(<WorkspaceStage panelId="jobmap" />);
    expect(body.scrollTop).toBe(0);

    rerender(<WorkspaceStage panelId="landscape" />);
    expect(body.scrollTop).toBe(180);
  });

  it("contains render failures inside PanelBoundary and recovers on retry", () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      render(<WorkspaceStage panelId={"broken" as never} />);
      expect(screen.getByRole("alert")).toBeInTheDocument();

      brokenStage.fail = false;
      fireEvent.click(screen.getByRole("button", { name: /retry/i }));
      expect(screen.getByText("The stage recovered.")).toBeInTheDocument();
    } finally {
      errorSpy.mockRestore();
    }
  });
});
