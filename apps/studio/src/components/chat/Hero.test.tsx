import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadIntroDraft } from "../../lib/intro";
import { featuredStarterReferences } from "../../lib/starterReferences";
import { Hero } from "./Hero";

const harness = vi.hoisted(() => ({
  state: {
    displayName: "",
    canvas: null as unknown,
    llmHealth: { healthy: true, message: "ok" },
    brief: null as unknown,
    openSetup: vi.fn(),
  },
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => harness.state,
}));

const EMPTY_CANVAS = { jobs: [], outcomes: [], evidence: [], steps: [] };

beforeEach(() => {
  localStorage.clear();
  harness.state.canvas = EMPTY_CANVAS;
  harness.state.brief = null;
  vi.mocked(harness.state.openSetup).mockClear();
});

describe("Hero starter references", () => {
  it("offers three published problems on a blank studio", () => {
    render(<Hero />);

    expect(screen.getByRole("region", { name: "Starter references" })).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: /YC RFS · Winter 2027/ }),
    ).toHaveLength(3);
  });

  it("stays quiet once a brief exists", () => {
    harness.state.brief = { product_name: "Deploy tool" };
    render(<Hero />);

    expect(screen.queryByRole("region", { name: "Starter references" })).toBeNull();
  });

  it("stays quiet once there is a job", () => {
    harness.state.canvas = { ...EMPTY_CANVAS, jobs: [{ id: "JOB-1" }] };
    render(<Hero />);

    expect(screen.queryByRole("region", { name: "Starter references" })).toBeNull();
  });

  it("opens the interview on the reference's summary", async () => {
    render(<Hero />);

    const [first] = featuredStarterReferences();
    await userEvent.click(screen.getByRole("button", { name: (name: string) => name.includes(first.title) }));

    expect(harness.state.openSetup).toHaveBeenCalledTimes(1);
    const draft = loadIntroDraft();
    expect(draft.answers).toMatchObject(first.introAnswers);
    expect(draft.turn).toBe(5);
  });

  it("opens the interview empty when the person brings their own context", async () => {
    render(<Hero />);

    await userEvent.click(screen.getByRole("button", { name: "I'll enter my own context" }));

    expect(harness.state.openSetup).toHaveBeenCalledTimes(1);
    expect(loadIntroDraft().answers).toEqual({});
  });
});
