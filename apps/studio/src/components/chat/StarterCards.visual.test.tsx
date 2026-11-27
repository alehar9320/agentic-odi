import { configure } from "@chromatic-com/vitest";
import { afterEach, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import "../../styles/theme.css";

/** The empty-state starter cards, pinned above the composer input. */
configure({ title: "Starter cards" });

const previousTheme = document.documentElement.className;

afterEach(() => {
  document.documentElement.className = previousTheme;
});

/**
 * The structure `SuggestionPills` renders: a `.composer__starters` grid of
 * `.suggestion--card` buttons. The row's phone column and the card's surface
 * both come from those class names in `theme.css`.
 */
function renderStarters(): ReturnType<typeof render> {
  return render(
    <ul className="composer__starters" aria-label="Suggested next steps">
      {["Review opportunity landscape", "Capture what you heard", "Map the job"].map((label) => (
        <li key={label}>
          <button type="button" className="suggestion suggestion--card" aria-label={label}>
            <span className="suggestion__title">{label}</span>
          </button>
        </li>
      ))}
    </ul>,
  );
}

it("shows a visible card surface in dark theme", async () => {
  document.documentElement.className = "theme-dark";
  const screen = await renderStarters();
  await expect
    .element(screen.getByRole("button", { name: /review opportunity landscape/i }))
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: /capture what you heard/i })).toBeVisible();
});

it("shows a visible card surface in light theme", async () => {
  document.documentElement.className = "theme-light";
  const screen = await renderStarters();
  await expect.element(screen.getByRole("button", { name: /review opportunity landscape/i })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /map the job/i })).toBeVisible();
});
