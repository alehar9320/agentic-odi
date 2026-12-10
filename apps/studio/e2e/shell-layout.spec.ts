import { expect, test } from "./fixtures";
import { openStudio } from "./helpers";

/**
 * With no banner to show, the shell must start at the top of the window.
 *
 * The top banner dock always mounts (Radix keeps its viewport registered), and
 * it is an `<ol>`, so the user agent's list margins can reserve a strip above
 * the whole shell even while the dock is collapsed. jsdom cannot see that, so
 * the gap is measured here, in a real browser.
 */
test.describe("the shell with no banners", () => {
  test.use({ serviceWorkers: "block" });

  test("starts at the top of the window, not below an empty banner strip", async ({ page }) => {
    await page.route("**/api/health/llm", (route) =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ healthy: true, message: "ok" }),
      }),
    );
    await openStudio(page);

    const dock = page.locator(".banner-dock--top");
    await expect(dock).toHaveClass(/banner-dock--empty/);

    const shellTop = await page
      .locator(".shell")
      .evaluate((node) => node.getBoundingClientRect().top);
    expect(shellTop).toBe(0);

    // Only the bar's own small breathing space separates it from the edge.
    const barTop = await page
      .locator(".shell__center > .bar")
      .evaluate((node) => node.getBoundingClientRect().top);
    expect(barTop).toBeGreaterThan(0);
    expect(barTop).toBeLessThanOrEqual(8);
  });
});
