import { expect, test } from "./fixtures";
import { openStudio } from "./helpers";

const MOBILE_VIEWPORTS = [
  { name: "iPhone SE", width: 375, height: 667 },
  { name: "iPhone 14", width: 390, height: 844 },
];

test.describe("mobile first-impression layout", () => {
  for (const viewport of MOBILE_VIEWPORTS) {
    test(`keeps composer prominent and suggestions readable on ${viewport.name}`, async ({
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

      expect(shellBox).not.toBeNull();
      expect(inputBox).not.toBeNull();

      // Composer box must have generous vertical stature and never collapse.
      expect(shellBox!.height).toBeGreaterThanOrEqual(88);
      expect(inputBox!.height).toBeGreaterThanOrEqual(48);

      // The starters are three stacked cards, not a sideways rail: each is a
      // comfortable target, fully on screen, and the container does not scroll.
      const cards = page.locator(".composer__starters .suggestion--card");
      await expect(cards).toHaveCount(3);
      for (let i = 0; i < 3; i += 1) {
        const cardBox = await cards.nth(i).boundingBox();
        expect(cardBox).not.toBeNull();
        expect(cardBox!.height).toBeGreaterThanOrEqual(44);
        expect(cardBox!.x).toBeGreaterThanOrEqual(0);
        expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(viewport.width + 1);
      }

      const innerOverflow = await page
        .locator(".composer__starters")
        .evaluate((el) => el.scrollWidth - el.clientWidth);
      expect(innerOverflow).toBeLessThanOrEqual(1);
    });
  }
});
