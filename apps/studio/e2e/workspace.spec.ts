import { expect, test } from "./fixtures";

import { lens, offlineNotice, openStudio, rail, seedOutcomes } from "./helpers";

/**
 * The Studio is a single surface with views that open beside the
 * conversation. These tests cover opening a view, that it is announced
 * correctly to assistive technology, and that it closes again.
 */
const OUTCOME = {
  statement: "Minimize the time to deploy a service when releasing a hotfix",
  importance: 9.2,
  satisfaction: 3.1,
};

test.describe("the workspace", () => {
  test("opens a view from the workbench rail", { tag: "@smoke" }, async ({ page, request }) => {
    await seedOutcomes(request, [OUTCOME]);
    await openStudio(page);

    // The rail only appears once there is something to look at.
    const landscape = rail(page).getByRole("button", { name: /^Where to focus,/ });
    await expect(landscape).toBeVisible();

    await landscape.click();
    await expect(lens(page, "Where to focus")).toBeVisible();
  });

  test("makes the open view the stage, and the rail comes back with the thread", async ({
    page,
    request,
  }) => {
    await seedOutcomes(request, [OUTCOME]);
    await openStudio(page);

    const landscape = rail(page).getByRole("button", { name: /^Where to focus,/ });
    await expect(landscape).not.toHaveAttribute("aria-current", "page");

    await landscape.click();
    await expect(lens(page, "Where to focus")).toBeVisible();
    // The lens is the stage now, so the rail is not beside it to mark the
    // current view; the lens announces itself by its heading instead.
    await expect(page.getByRole("heading", { name: "Where to focus" })).toBeVisible();
    await expect(rail(page)).toBeHidden();

    await page.getByRole("button", { name: "Close workspace view" }).click();
    await expect(landscape).toBeVisible();
    await expect(landscape).not.toHaveAttribute("aria-current", "page");
  });

  test("closes the open view", async ({ page, request }) => {
    await seedOutcomes(request, [OUTCOME]);
    await openStudio(page);

    await rail(page).getByRole("button", { name: /^Where to focus,/ }).click();
    await expect(lens(page, "Where to focus")).toBeVisible();

    await page.getByRole("button", { name: "Close workspace view" }).click();
    await expect(lens(page, "Where to focus")).toBeHidden();
  });

  test("closes the open view with Escape", async ({ page, request }) => {
    await seedOutcomes(request, [OUTCOME]);
    await openStudio(page);

    await rail(page).getByRole("button", { name: /^Where to focus,/ }).click();
    await expect(lens(page, "Where to focus")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(lens(page, "Where to focus")).toBeHidden();
  });

  test("offers a way into the settings", async ({ page }) => {
    await openStudio(page);

    await page.getByRole("button", { name: "Open settings" }).click();

    const settings = lens(page, "Settings");
    await expect(settings).toBeVisible();
    // Settings opens on Model; the studio bridge URL lives in Connections, one
    // click away through the index.
    await settings
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Connections", exact: true })
      .click();
    await expect(settings.getByLabel("MCP server URL")).toBeVisible();
  });

  test("says so when no model is reachable", async ({ page }) => {
    await openStudio(page);

    // No model is reachable during the test run, so the bar says so.
    await expect(page.getByRole("button", { name: "Local mode" })).toBeVisible();
    await expect(offlineNotice(page)).toBeVisible();
  });
});
