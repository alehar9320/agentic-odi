import { expect, test } from "./fixtures";
import { waitForStudioReady } from "./helpers";
import type { Page } from "@playwright/test";

/**
 * openStudio pins `guidedTour:off`, which hides the Quick tour menu item and
 * would fail this spec at the tour step. Leave the feature enabled and dismiss
 * it through storage instead, so the tour starts only when it is opened.
 */
async function openStudioForTour(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.localStorage.setItem("studio.setupDismissed", "1");
    window.localStorage.setItem("studio.layout.leftDrawerOpen", "true");
    window.localStorage.setItem("studio.guidedTour.v1", "dismissed");
  });
  await page.goto("/?flags=firstRunWizard:off");
  await waitForStudioReady(page);
}

const VIEWPORTS = [
  { width: 375, height: 667 },
  { width: 390, height: 890 },
  { width: 414, height: 896 },
];

for (const viewport of VIEWPORTS) {
  test(`empty stage touch targets at ${viewport.width}x${viewport.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await openStudioForTour(page);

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
            el.getAttribute("aria-label") ||
            el.textContent?.trim().slice(0, 40) ||
            el.tagName;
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
      const card = starters.nth(i);
      await expect(card).toBeVisible();
      const box = await card.boundingBox();
      expect(box).not.toBeNull();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
      await expect(card.locator(".suggestion__description")).toBeVisible();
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
    const nav = page.getByRole("button", { name: /^(Open menu|Show navigation)/ });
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
    await popover.locator(".driver-popover-close-btn").click();
    await expect(popover).toBeHidden();
  });
}