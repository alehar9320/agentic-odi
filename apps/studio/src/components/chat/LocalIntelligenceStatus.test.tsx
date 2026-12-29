import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { LocalIntelligenceStatus } from "./LocalIntelligenceStatus";
import type { RouterSnapshot } from "../../bff/chat/localRouter";

const harness = vi.hoisted(() => ({
  openPanel: vi.fn(),
  warmStarter: vi.fn(),
  upgradeToStandard: vi.fn(),
  setAutoWarmup: vi.fn(),
  snapshot: {
    activeTier: "deterministic",
    level: 1,
    shortLabel: "Built-in assistant",
    expectation:
      "Instant built-in ODI commands (add job, add outcome, remember) and structured guidance. No external model connected.",
    modelId: null,
    warmup: { phase: "idle", targetLabel: null, progress: 0, detail: null },
    canWarmStarter: true,
    canUpgradeStandard: true,
    autoWarmupEnabled: true,
    blockReason: null,
  } as RouterSnapshot,
}));

vi.mock("../../state/StudioContext", () => ({
  useStudio: () => ({ openPanel: harness.openPanel }),
}));

vi.mock("../../hooks/useLocalLlmRouter", () => ({
  useLocalLlmRouter: () => harness.snapshot,
}));

vi.mock("../../bff/chat/localRouter", () => ({
  browserLlmRouter: {
    warmStarter: harness.warmStarter,
    upgradeToStandard: harness.upgradeToStandard,
    setAutoWarmup: harness.setAutoWarmup,
  },
}));

describe("LocalIntelligenceStatus", () => {
  beforeEach(() => {
    harness.openPanel.mockReset();
    harness.warmStarter.mockReset();
    harness.upgradeToStandard.mockReset();
    harness.setAutoWarmup.mockReset();
    harness.snapshot = {
      activeTier: "deterministic",
      level: 1,
      shortLabel: "Built-in assistant",
      expectation:
        "Instant built-in ODI commands (add job, add outcome, remember) and structured guidance. No external model connected.",
      modelId: null,
      warmup: { phase: "idle", targetLabel: null, progress: 0, detail: null },
      canWarmStarter: true,
      canUpgradeStandard: true,
      autoWarmupEnabled: true,
      blockReason: null,
    };
  });

  it("renders exact 'Built-in assistant' at Level 1 idle and opens popover with honest expectation copy", () => {
    render(<LocalIntelligenceStatus />);
    const trigger = screen.getByRole("button", { name: /Built-in assistant/i });
    expect(trigger).toHaveTextContent("Built-in assistant");

    fireEvent.click(trigger);
    expect(screen.getByText(/Instant built-in ODI commands/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Warm up on-device AI/i }));
    expect(harness.warmStarter).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: /Connect API provider/i }));
    expect(harness.openPanel).toHaveBeenCalledWith("settings");
  });

  it("shows discrete warming progress and Pause control while downloading", () => {
    harness.snapshot = {
      ...harness.snapshot,
      warmup: { phase: "downloading", targetLabel: "On-device AI", progress: 0.42, detail: null },
    };
    render(<LocalIntelligenceStatus />);
    const trigger = screen.getByRole("button", { name: /Warming AI 42%/i });
    expect(trigger).toHaveTextContent("Built-in assistant · Warming AI 42%");

    fireEvent.click(trigger);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
    fireEvent.click(screen.getByRole("button", { name: /Pause/i }));
    expect(harness.setAutoWarmup).toHaveBeenCalledWith(false);
  });

  it("shows On-device AI at Level 2 and offers 1-click upgrade to On-device AI+", () => {
    harness.snapshot = {
      ...harness.snapshot,
      activeTier: "webgpu-starter",
      level: 2,
      shortLabel: "On-device AI",
      expectation: "Prose answers run privately on this device via WebGPU.",
      warmup: { phase: "ready", targetLabel: "On-device AI", progress: 1, detail: null },
      canWarmStarter: false,
      canUpgradeStandard: true,
    };
    render(<LocalIntelligenceStatus />);
    const trigger = screen.getByRole("button", { name: /On-device AI/i });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole("button", { name: /Upgrade to On-device AI\+/i }));
    expect(harness.upgradeToStandard).toHaveBeenCalledOnce();
  });

  it("closes the popover when Connect API provider is clicked", () => {
    render(<LocalIntelligenceStatus />);
    const trigger = screen.getByRole("button", { name: /Built-in assistant/i });
    fireEvent.click(trigger);
    const connectBtn = screen.getByRole("button", { name: /Connect API provider/i });
    fireEvent.click(connectBtn);
    expect(harness.openPanel).toHaveBeenCalledWith("settings");
    expect(screen.queryByRole("button", { name: /Connect API provider/i })).toBeNull();
  });
});
