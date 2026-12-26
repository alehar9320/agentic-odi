import { expect, test } from "./fixtures";
import { openStudio } from "./helpers";

const THEMES = ["dark", "light"] as const;
const MIN = 12.48;

/** Force a theme before the app boots, the way the Settings panel would. */
async function setTheme(page: import("@playwright/test").Page, theme: string): Promise<void> {
  await page.addInitScript((value) => {
    const raw = window.localStorage.getItem("studio.settings");
    const settings = raw ? JSON.parse(raw) : {};
    settings.theme = value;
    window.localStorage.setItem("studio.settings", JSON.stringify(settings));
  }, theme);
}

const fontSize = (locator: import("@playwright/test").Locator) =>
  locator.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));

for (const theme of THEMES) {
  test(`functional text floor at 1440px (${theme})`, async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await setTheme(page, theme);
    await openStudio(page);

    const picker = page.locator(".model-picker");
    expect(await fontSize(picker.locator(".model-picker__trigger"))).toBeGreaterThanOrEqual(MIN);
    expect(await fontSize(picker.locator(".model-picker__value"))).toBeGreaterThanOrEqual(MIN);

    await page.getByRole("button", { name: /^Studio menu/ }).click();
    await page.getByRole("menuitem", { name: "Quick tour" }).click();
    const popover = page.locator(".driver-popover");
    await expect(popover).toBeVisible();
    expect(await fontSize(popover.locator(".driver-popover-prev-btn"))).toBeGreaterThanOrEqual(MIN);
    expect(await fontSize(popover.locator(".driver-popover-next-btn"))).toBeGreaterThanOrEqual(MIN);
    await popover.locator(".driver-popover-close-btn").click();
    await expect(popover).toBeHidden();

    await page.getByRole("button", { name: "Search everything" }).click();
    const input = page.locator(".command-palette__input").first();
    await input.fill("help");
    const description = page.locator(".palette__description").first();
    await expect(description).toBeVisible();
    expect(await fontSize(description)).toBeGreaterThanOrEqual(MIN);
  });
}
