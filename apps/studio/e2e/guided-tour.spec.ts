import { expect, test } from "./fixtures";
import { dismissConnectorSuggestion, waitForStudioReady } from "./helpers";

test.describe("guided tour", () => {
  test("a fresh visit stays quiet and Studio menu > Quick tour opens the tour", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem("studio.layout.leftDrawerOpen", "true");
    });
    // Wizard off so it does not cover the drawer. Do NOT set the guided tour key or flag.
    await page.goto("/?flags=firstRunWizard:off");
    await waitForStudioReady(page);
    await dismissConnectorSuggestion(page);

    await page.waitForTimeout(1500);
    await expect(page.locator(".driver-overlay")).toHaveCount(0);
    await expect(page.locator(".driver-popover")).toHaveCount(0);

    await page.getByRole("button", { name: "Studio menu" }).click();
    await page.getByRole("menuitem", { name: "Quick tour" }).click();

    const popover = page.locator(".driver-popover");
    await expect(popover).toBeVisible();
    await expect(popover).toContainText("Start with a sentence");
    // The adapter drops steps whose target is not on the page (driverAdapter
    // filters them), and a fresh context-less studio has no `starters` row, so
    // the tour opens at "1 of 3" here, not "1 of 4". Assert the first step
    // rather than a fixed total.
    await expect(popover).toContainText(/1 of \d+/);

    const focusInPopover = () =>
      page.evaluate(() => Boolean(document.activeElement?.closest(".driver-popover")));
    await expect.poll(focusInPopover).toBe(true);
    for (let i = 0; i < 6; i += 1) {
      await page.keyboard.press("Tab");
      expect(await focusInPopover()).toBe(true);
    }

    await page.keyboard.press("Escape");
    await expect(popover).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem("studio.guidedTour.v1"))).toBe(
      "dismissed",
    );
    expect(
      await page.evaluate(() => document.activeElement?.getAttribute("aria-label") ?? ""),
    ).toContain("Studio menu");
  });
});
