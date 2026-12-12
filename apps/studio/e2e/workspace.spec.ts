import { expect, test } from "./fixtures";

import { lens, openStudio, rail, seedOutcomes } from "./helpers";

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

  test("marks the open view as current", async ({ page, request }) => {
    await seedOutcomes(request, [OUTCOME]);
    await openStudio(page);

    const landscape = rail(page).getByRole("button", { name: /^Where to focus,/ });
    await expect(landscape).not.toHaveAttribute("aria-current", "page");

    await landscape.click();
    await expect(landscape).toHaveAttribute("aria-current", "page");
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

  test("says which conversation and which artifact the lens shows", async ({ page, request }) => {
    await seedOutcomes(request, [OUTCOME]);
    await openStudio(page);

    await rail(page).getByRole("button", { name: /^Where to focus,/ }).click();

    const opened = lens(page, "Where to focus");
    const crumb = opened.getByRole("navigation", { name: "Where you are" });
    await expect(crumb).toBeVisible();
    await expect(crumb.getByText("Where to focus", { exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  test("switches to a sibling view from the lens header", async ({ page, request }) => {
    await seedOutcomes(request, [OUTCOME]);
    await openStudio(page);

    await rail(page).getByRole("button", { name: /^Where to focus,/ }).click();

    const switcher = lens(page, "Where to focus").getByRole("navigation", {
      name: "Workspace views",
    });
    await switcher.getByRole("button", { name: /^Records,/ }).click();

    const opened = lens(page, "Records");
    await expect(opened).toBeVisible();
    await expect(
      opened.getByRole("navigation", { name: "Workspace views" }).getByRole("button", {
        name: /^Records,/,
      }),
    ).toHaveAttribute("aria-current", "page");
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

  test("names the missing model without announcing an outage", async ({ page }) => {
    await openStudio(page);

    // No model is reachable during the test run, so the bar says so — and that
    // is a supported state, not an outage. #507 removed the strip that used to
    // announce it, and this is the line that fails if it comes back.
    await expect(page.getByRole("button", { name: /Model status: Local mode/i })).toBeVisible();
    await expect(page.locator(".banner").filter({ hasText: "Working by hand" })).toHaveCount(0);
  });
});
