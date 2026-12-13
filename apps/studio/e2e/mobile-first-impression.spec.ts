import { expect, test } from "./fixtures";
import { openStudio } from "./helpers";

const MOBILE_VIEWPORTS = [
  { name: "iPhone SE", width: 375, height: 667 },
  { name: "iPhone 14", width: 390, height: 844 },
];

test.describe("mobile first-impression layout", () => {
  for (const viewport of MOBILE_VIEWPORTS) {
    test(`keeps composer prominent and suggestions compact on ${viewport.name}`, async ({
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

      // Starter cards (#600) must stay a single compact horizontal row on
      // mobile — one card tall, never three stacked cards burying the
      // composer. The >=720px three-column grid does not apply here.
      expect(startersBox!.height).toBeLessThanOrEqual(160);

      const cards = page.locator(".composer__starters .suggestion--card");
      await expect(cards).toHaveCount(3);
      await expect(
        page.locator(".composer__starters .suggestion--pill"),
      ).toHaveCount(0);
      for (let i = 0; i < 3; i += 1) {
        const cardBox = await cards.nth(i).boundingBox();
        expect(cardBox).not.toBeNull();
        expect(cardBox!.height).toBeLessThanOrEqual(160);
        if (i === 0) {
          // The first card is fully on screen and on the same row as the rest.
          expect(cardBox!.x).toBeGreaterThanOrEqual(0);
          expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(viewport.width);
        } else {
          const firstBox = await cards.nth(0).boundingBox();
          expect(Math.abs(cardBox!.y - firstBox!.y)).toBeLessThanOrEqual(1);
        }
      }
    });
  }
});
