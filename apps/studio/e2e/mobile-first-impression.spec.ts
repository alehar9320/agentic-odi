import { expect, test } from "./fixtures";
import { openStudio } from "./helpers";

const MOBILE_VIEWPORTS = [
  { name: "iPhone SE", width: 375, height: 667 },
  { name: "iPhone 14", width: 390, height: 844 },
];

test.describe("mobile first-impression layout", () => {
  for (const viewport of MOBILE_VIEWPORTS) {
    test(`keeps composer prominent and shows starter cards as a grid on ${viewport.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await openStudio(page);

      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow).toBeLessThanOrEqual(0);

      const shellBox = await page.locator(".composer__shell").boundingBox();
      const inputBox = await page.locator(".composer__input").boundingBox();
      const startersBox = await page.locator(".composer__starters").boundingBox();

      expect(shellBox).not.toBeNull();
      expect(inputBox).not.toBeNull();
      expect(startersBox).not.toBeNull();

      // Composer box must have generous vertical stature and never collapse.
      expect(shellBox!.height).toBeGreaterThanOrEqual(88);
      expect(inputBox!.height).toBeGreaterThanOrEqual(48);

      // Starter cards render as a single-column grid on mobile (3 cards × ~132px + gaps ≈ 418px).
      expect(startersBox!.height).toBeGreaterThanOrEqual(380);
      expect(startersBox!.height).toBeLessThanOrEqual(480);
      expect(shellBox!.height).toBeGreaterThan(inputBox!.height);

      // Every starter card shows title and preview (multi-line, min-height 132px).
      const cards = page.locator(".composer__starters .suggestion--card");
      await expect(cards).toHaveCount(3);
      for (let i = 0; i < 3; i += 1) {
        const cardBox = await cards.nth(i).boundingBox();
        expect(cardBox).not.toBeNull();
        expect(cardBox!.height).toBeGreaterThanOrEqual(120);
        expect(cardBox!.height).toBeLessThanOrEqual(160);
      }

      // Landscape link button is present beneath the grid.
      const landscapeLink = page.locator(".composer__starter--link");
      await expect(landscapeLink).toBeVisible();
      await expect(landscapeLink).toHaveText("Review opportunity landscape");
    });
  }
});
