import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

import { openStudio, rail } from "./helpers";
import { MULTI_JOB, RECORD_JOB, seedCanvas, seedSegments } from "./visual/fixtures";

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
  // On mobile (width <= 1023), the left drawer is a Sheet that starts closed.
  // Open it via the "Show navigation" button in the ShellBar before clicking the rail item.
  const viewport = page.viewportSize();
  if (viewport && viewport.width <= 1023) {
    await page.getByRole("button", { name: "Show navigation" }).click();
    // Wait for the drawer to open and the rail to be visible
    await expect(rail(page)).toBeVisible({ timeout: 15_000 });
    // Give the Sheet animation a moment to settle so the scrim doesn't intercept the rail click
    await page.waitForTimeout(500);
  }
  // Rail button names may include a count suffix (e.g., "Records, 1"), so match the prefix
  const railButton = rail(page).getByRole("button", { name: new RegExp(`^${view.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:,|$)`) });
  // On mobile, the rail may scroll; ensure the button is in view before clicking
  if (viewport && viewport.width <= 1023) {
    await railButton.scrollIntoViewIfNeeded();
    // The left drawer's scrim overlay can intercept clicks; use force click to bypass
    await railButton.click({ force: true, timeout: 10_000 });
  } else {
    await railButton.click();
  }
  // Wait for the lens to open: desktop uses role="complementary", mobile uses role="dialog"
  if (viewport && viewport.width <= 1023) {
    // Mobile Sheet animation can take a moment; wait for the dialog to be visible
    // The dialog's accessible name comes from the SheetTitle (h2), which matches the panel title.
    // Use a partial match since the name may include additional context.
    await expect(page.getByRole("dialog", { name: new RegExp(view, "i") })).toBeVisible({ timeout: 20_000 });
  } else {
    // Desktop lens uses role="complementary" with aria-labelledby; name may include count
    await expect(page.getByRole("complementary", { name: view })).toBeVisible({ timeout: 10_000 });
  }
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

        await expect(page.getByText("Opportunity Landscape")).toBeVisible();

        await expect(page).toHaveScreenshot(
          `landscape-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the capture panel at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        await seedCanvas(request, RECORD_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openStudio(page);
        // On mobile, open the drawer first to access the banner, then close it so the banner is clickable
        const vp = page.viewportSize();
        if (vp && vp.width <= 1023) {
          await page.getByRole("button", { name: "Show navigation" }).click();
          await expect(rail(page)).toBeVisible({ timeout: 15_000 });
          // Close drawer so banner is not covered by scrim
          await page.getByRole("button", { name: "Hide navigation" }).click();
          // Wait for the scrim to fully disappear (data-state="closed") before clicking the banner
          await expect(page.locator('[data-state="open"].fixed.inset-0')).toBeHidden({ timeout: 10_000 });
          await expect(rail(page)).toBeHidden({ timeout: 5_000 });
        }
        await page
          .locator(".banner")
          .filter({ hasText: "Working by hand" })
          .getByRole("button", { name: "Capture an outcome" })
          .click({ timeout: 15_000 });

        // On mobile the capture panel opens as a dialog, on desktop as complementary
        if (vp && vp.width <= 1023) {
          await expect(page.getByRole("dialog", { name: "Add what you heard" })).toBeVisible({ timeout: 15_000 });
        } else {
          await expect(page.getByRole("complementary", { name: "Add what you heard" })).toBeVisible({ timeout: 10_000 });
        }

        await expect(page).toHaveScreenshot(
          `capture-${viewport.name}-${theme}.png`,
          { mask: [page.locator("#dc-job")] },
        );
      });

      test(`renders the job map at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        await seedCanvas(request, MULTI_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Steps in the job");

        await expect(page.getByText("Write the runbook")).toBeVisible();

        await expect(page).toHaveScreenshot(
          `jobmap-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the segments view at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        const jobId = await seedCanvas(request, MULTI_JOB);
        await seedSegments(request, jobId);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Who this is for");

        await expect(
          page.getByRole("heading", { name: /the people this job describes/ }),
        ).toBeVisible();

        await expect(page).toHaveScreenshot(
          `segments-${viewport.name}-${theme}.png`,
          {
            mask: [
              page.locator(".ui-field", { hasText: "Why this verdict" }).locator("dd"),
            ],
          },
        );
      });

      test(`renders the evidence view at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        const jobId = await seedCanvas(request, MULTI_JOB);
        await seedSegments(request, jobId);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "What customers said");

        await expect(page.getByText("On-call incident report")).toBeVisible();

        await expect(page).toHaveScreenshot(
          `evidence-${viewport.name}-${theme}.png`,
        );
      });
    }
  }
});

test.describe("mobile viewport overflow checks", () => {
  const mobileViewport = { width: 390, height: 844 };

  for (const theme of THEMES) {
    test(`landscape does not clip at 390px in ${theme} theme`, async ({
      page,
      request,
    }) => {
      const jobId = await seedCanvas(request, MULTI_JOB);
      await seedSegments(request, jobId);
      await emulateTheme(page, theme);
      await page.setViewportSize(mobileViewport);

      await openView(page, "Where to focus");

      await expect(page.getByText("Opportunity Landscape")).toBeVisible();

      await expect(page).toHaveScreenshot(
        `landscape-mobile-${theme}-overflow.png`,
      );
    });

    test(`segments does not clip at 390px in ${theme} theme`, async ({
      page,
      request,
    }) => {
      const jobId = await seedCanvas(request, MULTI_JOB);
      await seedSegments(request, jobId);
      await emulateTheme(page, theme);
      await page.setViewportSize(mobileViewport);

      await openView(page, "Who this is for");

      await expect(
        page.getByRole("heading", { name: /the people this job describes/ }),
      ).toBeVisible();

      await expect(page).toHaveScreenshot(
        `segments-mobile-${theme}-overflow.png`,
        {
          mask: [
            page.locator(".ui-field", { hasText: "Why this verdict" }).locator("dd"),
          ],
        },
      );
    });

    test(`long job name overflows deliberately at 390px in ${theme} theme`, async ({
      page,
      request,
    }) => {
      const longNameJob = {
        ...MULTI_JOB,
        name: "Deploy a service safely with a very long name that wraps",
      };
      const jobId = await seedCanvas(request, longNameJob);
      await seedSegments(request, jobId);
      await emulateTheme(page, theme);
      await page.setViewportSize(mobileViewport);

      await openView(page, "Where to focus");

      await expect(page.getByText("Opportunity Landscape")).toBeVisible();

      // This test captures the deliberate overflow behaviour; the baseline
      // documents how the layout handles a long name at 390px.
      await expect(page).toHaveScreenshot(
        `landscape-mobile-${theme}-long-name.png`,
      );
    });
  }
});