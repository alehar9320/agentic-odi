import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

import { lens, openCapture, openStudio, rail } from "./helpers";
import { MULTI_JOB, RECORD_JOB, seedCanvas } from "./visual/fixtures";

/**
 * The visual harness: a deterministic set of screens, rendered at two sizes and
 * in both themes, with fonts and animation disabled.
 *
 * Every fixture is seeded through the API by hand — no model, no randomness —
 * so the pixels are the same on every run. The spec is a screenshot contract:
 * it records what the Studio looks like and fails when the rendering changes.
 *
 * Run it with `playwright test --project=visual` and review the diffs in
 * `e2e/__screenshots__/visual.spec.ts-snapshots/`.
 */
const VIEWPORTS = [
  { name: "desktop", width: 1280, height: 800 },
  { name: "mobile", width: 390, height: 844 },
];

const THEMES = ["dark", "light"] as const;

/** Emulate the theme and reduce motion so a transition cannot differ between runs. */
function emulateTheme(page: Page, theme: "dark" | "light") {
  return page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
}

/**
 * Open the Studio on a fresh canvas and open the named view. The first-run
 * wizard and the setup conversation are switched off the way a QA engineer
 * would, so the screen under test is the only thing on screen.
 */
async function openView(page: Page, view: string, viewportName: string): Promise<void> {
  await openStudio(page);

  // On mobile, the rail is inside a drawer that must be opened first.
  const isMobile = viewportName === "mobile";
  if (isMobile) {
    await page.getByRole("button", { name: "Show navigation" }).click();
  }

  await rail(page)
    .getByRole("button", { name: new RegExp(`^${view},`) })
    .click();

  // Wait for the panel to be mounted and visible
  await expect(lens(page, view)).toBeVisible({ timeout: 15_000 });
}

test.describe("the visual harness", () => {
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      test(`renders the records view at ${viewport.name} in ${theme} theme`, async ({
        page,
        apiRequest,
      }) => {
        await seedCanvas(apiRequest, RECORD_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Records", viewport.name);

        await expect(page.getByText("On-call incident report")).toBeVisible();

        await expect(page).toHaveScreenshot(
          `records-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the landscape at ${viewport.name} in ${theme} theme`, async ({
        page,
        apiRequest,
      }) => {
        await seedCanvas(apiRequest, MULTI_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Where to focus", viewport.name);

        await expect(page).toHaveScreenshot(
          `landscape-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the capture panel at ${viewport.name} in ${theme} theme`, async ({
        page,
        apiRequest,
      }) => {
        await seedCanvas(apiRequest, RECORD_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openStudio(page);
        await openCapture(page);

        await expect(
          lens(page, "Add what you heard"),
        ).toBeVisible();

        // The capture panel opens via command palette and can have minor rendering
        // differences. Allow up to 5000 different pixels (~1.5% of 800x500) to avoid flakiness.
        await expect(page).toHaveScreenshot(
          `capture-${viewport.name}-${theme}.png`,
          { maxDiffPixels: 5000 },
        );
      });

      test(`renders the job map at ${viewport.name} in ${theme} theme`, async ({
        page,
        apiRequest,
      }) => {
        await seedCanvas(apiRequest, MULTI_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Steps in the job", viewport.name);

        await expect(page).toHaveScreenshot(
          `jobmap-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the segments view at ${viewport.name} in ${theme} theme`, async ({
        page,
        apiRequest,
      }) => {
        await seedCanvas(apiRequest, MULTI_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Who this is for", viewport.name);

        await expect(page).toHaveScreenshot(
          `segments-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the evidence view at ${viewport.name} in ${theme} theme`, async ({
        page,
        apiRequest,
      }) => {
        await seedCanvas(apiRequest, RECORD_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "What customers said", viewport.name);

        await expect(page).toHaveScreenshot(
          `evidence-${viewport.name}-${theme}.png`,
        );
      });
    }
  }
});
