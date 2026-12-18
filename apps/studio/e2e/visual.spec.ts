import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

import { lens, openStudio, rail } from "./helpers";
import { MULTI_JOB, RECORD_JOB, VISUAL_HARNESS_JOB, seedCanvas } from "./visual/fixtures";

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
async function openView(page: Page, view: string): Promise<void> {
  await openStudio(page);
  // On mobile the rail is collapsed behind a "Show navigation" button; on
  // desktop it renders inline. Reveal it if needed, then open the view.
  if (!(await rail(page).isVisible())) {
    await page.getByRole("button", { name: "Show navigation" }).click();
    await expect(rail(page)).toBeVisible();
  }
  await rail(page)
    .getByRole("button", { name: new RegExp(`^${view},`) })
    .click();
}

test.describe("the visual harness", () => {
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      test(`renders the records view at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        await seedCanvas(request, RECORD_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Records");

        await expect(lens(page, "Records")).toBeVisible();
        await expect(page.getByText("On-call incident report")).toBeVisible();

        await expect(page).toHaveScreenshot(
          `records-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the landscape at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        await seedCanvas(request, MULTI_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Where to focus");

        await expect(
          lens(page, "Where to focus"),
        ).toBeVisible();

        await expect(page).toHaveScreenshot(
          `landscape-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the job map at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        await seedCanvas(request, VISUAL_HARNESS_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Steps in the job");

        await expect(
          lens(page, "Steps in the job"),
        ).toBeVisible();

        await expect(page).toHaveScreenshot(
          `jobmap-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the segments view at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        await seedCanvas(request, VISUAL_HARNESS_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Who this is for");

        await expect(
          lens(page, "Who this is for"),
        ).toBeVisible();

        await expect(page).toHaveScreenshot(
          `segments-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the evidence view at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        await seedCanvas(request, VISUAL_HARNESS_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "What customers said");

        await expect(
          lens(page, "What customers said"),
        ).toBeVisible();

        await expect(page).toHaveScreenshot(
          `evidence-${viewport.name}-${theme}.png`,
        );
      });
    }
  }

  // Narrow viewport (390px) tests for Landscape and Segments — these views
  // must hold at mobile width without silent clipping.
  const NARROW_VIEWPORT = { name: "mobile", width: 390, height: 844 };
  for (const theme of THEMES) {
    test(`renders the landscape at narrow viewport in ${theme} theme`, async ({
      page,
      request,
    }) => {
      await seedCanvas(request, MULTI_JOB);
      await emulateTheme(page, theme);
      await page.setViewportSize({ width: NARROW_VIEWPORT.width, height: NARROW_VIEWPORT.height });

      await openView(page, "Where to focus");

      await expect(
        lens(page, "Where to focus"),
      ).toBeVisible();

      await expect(page).toHaveScreenshot(
        `landscape-${NARROW_VIEWPORT.name}-${theme}.png`,
      );
    });

    test(`renders the segments view at narrow viewport in ${theme} theme`, async ({
      page,
      request,
    }) => {
      await seedCanvas(request, VISUAL_HARNESS_JOB);
      await emulateTheme(page, theme);
      await page.setViewportSize({ width: NARROW_VIEWPORT.width, height: NARROW_VIEWPORT.height });

      await openView(page, "Who this is for");

      await expect(
        lens(page, "Who this is for"),
      ).toBeVisible();

      await expect(page).toHaveScreenshot(
        `segments-${NARROW_VIEWPORT.name}-${theme}.png`,
      );
    });

    // Deliberate overflow test: a seeded long job name that proves the layout
    // does not clip silently at 390px.
    test(`renders the job map with a long job name at narrow viewport in ${theme} theme`, async ({
      page,
      request,
    }) => {
      const longNameJob: typeof VISUAL_HARNESS_JOB = {
        ...VISUAL_HARNESS_JOB,
        name: "Deploy a service safely with an exceptionally long name",
      };
      await seedCanvas(request, longNameJob);
      await emulateTheme(page, theme);
      await page.setViewportSize({ width: NARROW_VIEWPORT.width, height: NARROW_VIEWPORT.height });

      await openView(page, "Steps in the job");

      await expect(
        lens(page, "Steps in the job"),
      ).toBeVisible();

      await expect(page).toHaveScreenshot(
        `jobmap-overflow-${NARROW_VIEWPORT.name}-${theme}.png`,
      );
    });
  }
});
