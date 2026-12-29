import { expect, test } from "./fixtures";
import { openStudio } from "./helpers";

/**
 * The phone touch-target contract (#1701).
 *
 * At 375-414 px every visible control on the empty stage is a 44 px target, the
 * three starter cards are stacked and readable instead of riding a sideways
 * rail, and the page never grows a horizontal scrollbar. Measurements are taken
 * from the rendered boxes, so the guarantees hold whatever the markup becomes.
 */
const VIEWPORTS = [
  { width: 375, height: 667 },
  { width: 390, height: 890 },
  { width: 414, height: 896 },
];

for (const viewport of VIEWPORTS) {
  test(`empty stage touch targets at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await openStudio(page);

    const small = await page.evaluate(() => {
      const out: string[] = [];
      const nodes = document.querySelectorAll<HTMLElement>(
        'button, a[href], input:not([type="hidden"]), select, textarea, [role="button"]',
      );
      for (const el of nodes) {
        if (el.closest(".sr-only, [aria-hidden='true'], [hidden]")) continue;
        if ((el as HTMLButtonElement).disabled) continue;
        if (el.closest(".driver-popover")) continue;
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.width < 44 || r.height < 44) {
          const label =
            el.getAttribute("aria-label") || el.textContent?.trim().slice(0, 40) || el.tagName;
          out.push(`${label}: ${Math.round(r.width)}x${Math.round(r.height)}`);
        }
      }
      return out;
    });
    expect(small).toEqual([]);

    // Send is disabled while the composer is empty, so measure it explicitly.
    const send = await page.locator(".composer__send").boundingBox();
    expect(send!.width).toBeGreaterThanOrEqual(48);
    expect(send!.height).toBeGreaterThanOrEqual(48);

    // All three starter cards are visible, >= 44 tall, inside the viewport, no inner horizontal scroll.
    const starters = page.locator(".suggestion--card");
    await expect(starters).toHaveCount(3);
    for (let i = 0; i < 3; i += 1) {
      const box = await starters.nth(i).boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
    }
    const innerOverflow = await page
      .locator(".composer__starters")
      .evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(innerOverflow).toBeLessThanOrEqual(1);

    const pageOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(pageOverflow).toBeLessThanOrEqual(1);

    // Open the tour through the drawer: Show navigation (if needed) -> Studio menu -> Quick tour.
    const nav = page.getByRole("button", { name: "Show navigation" });
    if (await nav.isVisible()) await nav.click();
    await page.getByRole("button", { name: /^Studio menu/ }).click();
    await page.getByRole("menuitem", { name: "Quick tour" }).click();
    const popover = page.locator(".driver-popover");
    await expect(popover).toBeVisible();
    for (const selector of [
      ".driver-popover-close-btn",
      ".driver-popover-prev-btn",
      ".driver-popover-next-btn",
    ]) {
      const box = await popover.locator(selector).boundingBox();
      expect(box, selector).not.toBeNull();
      expect(box!.width, selector).toBeGreaterThanOrEqual(44);
      expect(box!.height, selector).toBeGreaterThanOrEqual(44);
    }
    // #1696 owns Escape-to-dismiss; the close button works either way.
    await popover.locator(".driver-popover-close-btn").click();
    await expect(popover).toBeHidden();
  });
}
