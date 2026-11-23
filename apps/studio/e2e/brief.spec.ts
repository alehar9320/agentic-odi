import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

import { COMPOSER, CONVERSATION, lens, openStudio, seedOutcomes } from "./helpers";

/**
 * The decision brief is the document the studio writes for a review, and it is
 * the one surface whose contract is about paper: what a reader sees when they
 * press Print has to be the document, not the app. Playwright can emulate the
 * print media, which is what neither jsdom nor a unit test can check.
 *
 * `window.print` is replaced with a no-op because the print dialog is modal and
 * would block the run; marking the body is the half the stylesheet depends on.
 */
const OUTCOME = {
  statement: "Minimize the time to deploy a service when releasing a hotfix",
  importance: 9.2,
  satisfaction: 3.1,
};

const DOCUMENT = "Decision brief";

test.describe("the decision brief", () => {
  test("opens from the landscape header", async ({ page, request }) => {
    await seedOutcomes(request, [OUTCOME]);
    await openStudio(page);

    await railLandscape(page).click();
    await page.getByRole("button", { name: "Export brief" }).click();

    // The docked lens names itself with `aria-labelledby` and the mobile sheet
    // with `aria-label`; the accessible name is the one handle that holds in
    // both shells.
    await expect(lens(page, DOCUMENT)).toBeVisible();
    await expect(lens(page, DOCUMENT).getByRole("article", { name: DOCUMENT })).toContainText(
      "Minimize the time to deploy",
    );
  });

  test("opens with the slash command, without a model", async ({ page, request }) => {
    await seedOutcomes(request, [OUTCOME]);
    await openStudio(page);

    await page.getByRole("textbox", { name: COMPOSER }).fill("/brief");
    await page.keyboard.press("Enter");

    await expect(lens(page, DOCUMENT)).toBeVisible();
  });

  test("is not offered before there is anything to brief", async ({ page }) => {
    await openStudio(page);

    await page.getByRole("textbox", { name: COMPOSER }).fill("/landscape");
    await page.keyboard.press("Enter");

    // An empty canvas is one card, one sentence and one Capture action: the
    // lens offers no brief, no share and no filters until a record exists.
    const landscape = page.getByRole("complementary", { name: "Where to focus" });
    await expect(landscape.getByRole("button", { name: "Capture an outcome" })).toBeVisible();
    await expect(landscape.getByRole("button", { name: "Export brief" })).toHaveCount(0);
    await expect(landscape.getByRole("button", { name: "Share" })).toHaveCount(0);
    await expect(landscape.getByRole("textbox", { name: "Search outcomes" })).toHaveCount(0);
  });

  test("prints the document and nothing else", async ({ page, request }) => {
    await seedOutcomes(request, [OUTCOME]);
    await page.addInitScript(() => {
      window.print = () => {};
    });
    await openStudio(page);

    await page.getByRole("textbox", { name: COMPOSER }).fill("/brief");
    await page.keyboard.press("Enter");
    await lens(page, DOCUMENT).getByRole("button", { name: "Print / PDF" }).click();
    await expect(page.locator("body")).toHaveClass(/brief-printing/);

    await page.emulateMedia({ media: "print" });
    await expect(lens(page, DOCUMENT).getByRole("article", { name: DOCUMENT })).toBeVisible();
    // The bar's three actions are the app chrome on this sheet, so their
    // absence is what "the document, not the app" means.
    for (const action of ["Download .md", "Print / PDF", "Copy"]) {
      await expect(
        lens(page, DOCUMENT).getByRole("button", { name: action }),
      ).toBeHidden();
    }
    await expect(lens(page, DOCUMENT).getByRole("textbox", { name: /What argues against/ })).toBeHidden();
    await expect(page.getByRole("textbox", { name: COMPOSER })).toBeHidden();
    await expect(page.getByRole("log", { name: CONVERSATION })).toBeHidden();
  });

  test("carries an objection typed on the sheet into the document", async ({
    page,
    request,
  }) => {
    await seedOutcomes(request, [OUTCOME]);
    await openStudio(page);

    await page.getByRole("textbox", { name: COMPOSER }).fill("/brief");
    await page.keyboard.press("Enter");

    await lens(page, DOCUMENT)
      .getByRole("textbox", { name: "What argues against this?" })
      .fill("Release cadence is already a solved problem for this buyer.");

    await expect(lens(page, DOCUMENT).getByRole("article", { name: DOCUMENT })).toContainText(
      "Release cadence is already a solved problem",
    );
    await expect(lens(page, DOCUMENT).getByRole("article", { name: DOCUMENT })).toContainText(
      "author-supplied",
    );
  });
});

/** The landscape chip in the workbench rail. */
function railLandscape(page: Page) {
  return page
    .getByRole("navigation", { name: "Your work" })
    .getByRole("button", { name: /^Where to focus,/ });
}
