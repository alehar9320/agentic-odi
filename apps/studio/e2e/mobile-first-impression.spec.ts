import { expect, test } from "./fixtures";
import { openStudio } from "./helpers";

const MOBILE_VIEWPORTS = [
  { name: "iPhone SE", width: 375, height: 667 },
  { name: "iPhone 14", width: 390, height: 844 },
];

test.describe("mobile first-impression layout", () => {
  for (const viewport of MOBILE_VIEWPORTS) {
    test(`keeps composer prominent and stacks suggestions as cards on ${viewport.name}`, async ({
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

      // The starters stack as full-width cards; the container must not scroll.
      expect(startersBox!.height).toBeGreaterThanOrEqual(44);

      const cards = page.locator(".composer__starters .suggestion--card");
      await expect(cards).toHaveCount(3);
      for (let i = 0; i < 3; i += 1) {
        const card = cards.nth(i);
        await expect(card).toBeVisible();
        const cardBox = await card.boundingBox();
        expect(cardBox).not.toBeNull();
        expect(cardBox!.height).toBeGreaterThanOrEqual(44);
        expect(cardBox!.x).toBeGreaterThanOrEqual(0);
        expect(cardBox!.x + cardBox!.width).toBeLessThanOrEqual(viewport.width + 1);
        // The descriptions stay in the layout instead of being clipped away.
        await expect(card.locator(".suggestion__description")).toBeVisible();
      }

      // At the shortest supported phone, the hero and the whole composer fit
      // above the fold with the last starter card still visible.
      if (viewport.width === 375 && viewport.height === 667) {
        expect(shellBox!.y).toBeLessThanOrEqual(240);
        const lastCardBox = await cards.nth(2).boundingBox();
        expect(lastCardBox).not.toBeNull();
        expect(lastCardBox!.y).toBeGreaterThanOrEqual(0);
        expect(lastCardBox!.y + lastCardBox!.height).toBeLessThanOrEqual(667);
      }

      const innerOverflow = await page.locator(".composer__starters").evaluate(
        (el) => el.scrollWidth - el.clientWidth,
      );
      expect(innerOverflow).toBeLessThanOrEqual(1);

      // Every visible enabled control on the empty stage is a comfortable
      // touch target. Disabled controls (notably an empty-composer Send) are
      // measured separately in mobile-targets.spec.ts.
      const smallTargets = await page.evaluate(() => {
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
      expect(smallTargets).toEqual([]);
    });
  }
});
