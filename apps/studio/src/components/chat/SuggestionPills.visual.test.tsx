import { configure } from "@chromatic-com/vitest";
import { afterEach, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import "../../styles/theme.css";
import { SuggestionPills } from "./composerParts";
import { useStudio } from "../../state/StudioContext";
import { StudioRuntimeProvider } from "../../assistant/StudioRuntime";

vi.mock("../../state/StudioContext", () => ({
  useStudio: vi.fn(),
}));

configure({ title: "SuggestionPills" });

const previousTheme = document.documentElement.className;

afterEach(() => {
  document.documentElement.className = previousTheme;
});

const stubContext = (overrides: Record<string, unknown> = {}) =>
  ({
    messages: [],
    canvas: null,
    llmHealth: { healthy: true, message: "" },
    streaming: false,
    openPanel: vi.fn(),
    sendMessage: vi.fn(async () => {}),
    ...overrides,
  }) as unknown as ReturnType<typeof useStudio>;

function useTheme(theme: "theme-dark" | "theme-light") {
  document.documentElement.className = theme;
}

async function renderPills() {
  vi.mocked(useStudio).mockReturnValue(stubContext());
  return render(
    <StudioRuntimeProvider>
      <SuggestionPills />
    </StudioRuntimeProvider>,
  );
}

it("renders starter pills visibly in dark theme", async () => {
  useTheme("theme-dark");
  const screen = await renderPills();

  await expect
    .element(screen.getByRole("button", { name: /Turn 40 interview notes into one bet/i }))
    .toBeVisible();
  await expect.element(screen.getByRole("list")).toBeVisible();
});

it("renders starter pills visibly in light theme", async () => {
  useTheme("theme-light");
  const screen = await renderPills();

  await expect
    .element(screen.getByRole("button", { name: /Turn 40 interview notes into one bet/i }))
    .toBeVisible();
  await expect.element(screen.getByRole("list")).toBeVisible();
});

it("renders the starters as a single rail list above the composer", async () => {
  useTheme("theme-dark");
  const { container } = await renderPills();

  const list = container.querySelector("ul.composer__starters");
  expect(list).toBeTruthy();
  expect(list?.querySelectorAll("li").length).toBe(3);
  expect(container.querySelectorAll(".suggestion.suggestion--pill").length).toBe(3);
});
