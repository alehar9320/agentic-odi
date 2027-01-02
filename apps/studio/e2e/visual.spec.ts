import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

import {
  COMPOSER,
  dismissConnectorOffer,
  lens,
  openCapture,
  openStudio,
  rail,
} from "./helpers";
import { RECORD_JOB, SAMPLE_JOB, seedCanvas } from "./visual/fixtures";

/**
 * A name with no spaces and at the 64-character job-name limit, so it cannot
 * wrap at a word boundary. Opening Records at phone width must wrap it inside
 * the row or scroll the table, never let the page grow a horizontal scrollbar
 * or hide the text.
 */
const UNBREAKABLE_JOB_NAME = "W".repeat(64);

/** A canvas with one job whose name is the deliberate overflow case. */
const OVERFLOW_JOB = {
  name: UNBREAKABLE_JOB_NAME,
  description: "Platform engineers",
  steps: [{ name: "Write the runbook", order: 1 }],
  outcomes: [
    {
      statement: "Minimize the time to deploy a service when releasing a hotfix",
      importance: 9.2,
      satisfaction: 3.1,
    },
  ],
  evidence: [
    {
      name: "On-call incident report",
      source_name: "Incident log",
      source_kind: "manual",
      content:
        "Three deploys in the last month rolled back because the config was copied by hand.",
      url: "https://example.invalid/incidents/2026-03",
      item_type: "tool_result" as const,
    },
  ],
};

/**
 * The visual harness: a deterministic set of screens, rendered at two sizes and
 * in both themes, with fonts and animation disabled.
 *
 * Every fixture is seeded through the API by hand — no model, no randomness —
 * so the pixels are the same on every run. The spec is a screenshot contract:
 * it records what the Studio looks like and fails when the rendering changes.
 *
 * Run it with `playwright test --project=visual` and review the diffs in
 * `e2e/visual/__screenshots__/visual.spec.ts-snapshots/`.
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
 *
 * Under 600px the rail is a drawer behind "Show navigation"; open it the way
 * a person would, then pick the view, which closes the drawer again.
 */
async function openView(page: Page, view: string): Promise<void> {
  await openStudio(page);
  // The connector offer can land after the composer, over the workspace.
  // Dismiss it if it is showing so the rail click lands on the rail, not a
  // dialog. This is a best-effort check: if the offer renders later it is a
  // race the retry above the call sites cannot prevent, but in practice the
  // offer appears within the first seconds after boot.
  await dismissConnectorOffer(page);
  const showNav = page.getByRole("button", { name: /^(Open menu|Show navigation)/ });
  if (await showNav.isVisible()) {
    await showNav.click();
  }
  await rail(page)
    .getByRole("button", { name: new RegExp(`^${view},`) })
    .click();
  await expect(lens(page, view)).toBeVisible();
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
        await seedCanvas(request, SAMPLE_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Where to focus");

        await expect(
          lens(page, "Where to focus"),
        ).toBeVisible();
        // The landscape is lazy-loaded; wait for its content so the pin is the
        // loaded view, not the Suspense fallback.
        await expect(page.getByText(/Opportunity Landscape/i)).toBeVisible();

        await expect(page).toHaveScreenshot(
          `landscape-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the job map at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        await seedCanvas(request, SAMPLE_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "Steps in the job");

        await expect(lens(page, "Steps in the job")).toBeVisible();
        await expect(
          page.getByText(/Universal Job Map/i).first(),
        ).toBeVisible();

        await expect(page).toHaveScreenshot(
          `jobmap-${viewport.name}-${theme}.png`,
        );
      });

      test(`renders the evidence at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        await seedCanvas(request, SAMPLE_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openView(page, "What customers said");

        await expect(lens(page, "What customers said")).toBeVisible();
        // The evidence stream is lazy-loaded; the seeded record is the first
        // thing the loaded view renders.
        await expect(page.getByText("On-call incident report")).toBeVisible();

        await expect(page).toHaveScreenshot(
          `evidence-${viewport.name}-${theme}.png`,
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
        await dismissConnectorOffer(page);
        await openCapture(page);

        await expect(lens(page, "Add what you heard")).toBeVisible({
          // The command palette and the lazy panel can take a moment on a
          // narrow viewport; a slow open is not a broken panel.
          timeout: 20_000,
        });
        // The panel is lazy-loaded, and its Suspense fallback carries the same
        // title, so the title alone does not mean the pixels are stable.
        await expect(page.locator("#dc-statement")).toBeVisible({
          timeout: 20_000,
        });

        await expect(page).toHaveScreenshot(
          `capture-${viewport.name}-${theme}.png`,
          {
            // The job selector renders the seeded job's database id, which the
            // API mints per run. Mask the control: the panel's layout and
            // fields are the contract, not the identifier of a throwaway
            // canvas, and an id that changes every run would pin noise.
            mask: [page.locator("#dc-job")],
          },
        );
      });
    }
  }
});

/**
 * Open the Segments lens. The rail item only renders once the canvas has
 * segments, so the lens is opened through its command instead; the command
 * works on an empty canvas and at any viewport width.
 */
async function openSegments(page: Page): Promise<void> {
  await openStudio(page);
  // Dismiss any connector offer that rendered after the studio became ready,
  // before it can cover the composer.
  await dismissConnectorOffer(page);
  await page.getByRole("textbox", { name: COMPOSER }).fill("/segments");
  await page.keyboard.press("Enter");
  await expect(lens(page, "Who this is for")).toBeVisible();
}

test.describe("the segments lens", () => {
  for (const viewport of VIEWPORTS) {
    for (const theme of THEMES) {
      test(`renders the segments at ${viewport.name} in ${theme} theme`, async ({
        page,
        request,
      }) => {
        await seedCanvas(request, SAMPLE_JOB);
        await emulateTheme(page, theme);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });

        await openSegments(page);
        // The segments lens is lazy-loaded; wait for its subtitle so the pin
        // is the loaded view, not the Suspense fallback.
        await expect(
          page.getByText(/Who the scored outcomes point at/),
        ).toBeVisible();

        await expect(page).toHaveScreenshot(
          `segments-${viewport.name}-${theme}.png`,
        );
      });
    }
  }
});

test.describe("narrow-viewport stability", () => {
  test("the landscape holds at 390px without a horizontal page scrollbar", async ({
    page,
    request,
  }) => {
    await seedCanvas(request, SAMPLE_JOB);
    await emulateTheme(page, "dark");
    await page.setViewportSize({ width: 390, height: 844 });

    await openView(page, "Where to focus");

    await expect(lens(page, "Where to focus")).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test("the segments lens holds at 390px without a horizontal page scrollbar", async ({
    page,
    request,
  }) => {
    await seedCanvas(request, SAMPLE_JOB);
    await emulateTheme(page, "dark");
    await page.setViewportSize({ width: 390, height: 844 });

    await openSegments(page);
    await expectNoHorizontalOverflow(page);
  });

  test("a long job name wraps in Records instead of clipping or overflowing", async ({
    page,
    request,
  }) => {
    await seedCanvas(request, OVERFLOW_JOB);
    await emulateTheme(page, "dark");
    await page.setViewportSize({ width: 390, height: 844 });

    await openView(page, "Records");

    const row = page
      .getByRole("row")
      .filter({ hasText: UNBREAKABLE_JOB_NAME })
      .first();
    await expect(row).toBeVisible();
    await expect(
      page.getByRole("button", { name: UNBREAKABLE_JOB_NAME }),
    ).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
});

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(
    () =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}
