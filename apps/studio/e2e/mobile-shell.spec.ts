import { expect, test } from "./fixtures";
import { openStudio } from "./helpers";

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

/**
 * The shell must put the four primary destinations within one tap at 390px
 * without covering the composer or introducing horizontal scroll. The bottom
 * bar is a quick-nav: More opens the primary drawer, so every rail and
 * history destination remains reachable.
 */
test.describe("mobile shell", () => {
  test("offers four destinations in a bottom bar above the composer", async ({ page }) => {
    await page.setViewportSize(MOBILE);
    await openStudio(page);

    const nav = page.getByRole("navigation", { name: "Primary" });
    await expect(nav).toBeVisible();

    for (const label of ["Home", "Records", "Capture a quote", "Where to focus", "More"]) {
      await expect(nav.getByRole("button", { name: label, exact: true })).toBeVisible();
    }

    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);

    const composer = page.getByRole("textbox", { name: "Message the studio" });
    await expect(composer).toBeVisible();
    const composerBox = await composer.boundingBox();
    const navBox = await nav.boundingBox();
    expect(composerBox).not.toBeNull();
    expect(navBox).not.toBeNull();
    // The composer sits above the bar, not underneath it.
    expect(composerBox!.y + composerBox!.height).toBeLessThanOrEqual(navBox!.y + 1);

    await nav.getByRole("button", { name: "Records", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Records", exact: true })).toBeVisible();

    await nav.getByRole("button", { name: "Home", exact: true }).click();
    await expect(composer).toBeVisible();

    await nav.getByRole("button", { name: "Where to focus", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Where to focus", exact: true })).toBeVisible();

    // Dock into the non-modal mobile sheet and confirm the persistent bottom bar
    // remains above it and switches destinations without closing the sheet first.
    await page.getByRole("button", { name: "Open side-by-side" }).click();
    await expect(page.getByRole("dialog", { name: "Where to focus" })).toBeVisible();
    await nav.getByRole("button", { name: "Records", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Records", exact: true })).toBeVisible();

    await nav.getByRole("button", { name: "More", exact: true }).click();
    const drawer = page.getByRole("dialog", { name: "Studio navigation" });
    await expect(drawer).toBeVisible();
    // More is a menu, not a hidden destination: the drawer still carries the
    // primary actions the rail used to hold.
    await expect(drawer.getByRole("button", { name: "Start a new thread" })).toBeVisible();
  });

  test("captures a quote in one tap on a phone and files it as evidence", async ({ page }) => {
    await page.setViewportSize(MOBILE);
    await openStudio(page);

    const nav = page.getByRole("navigation", { name: "Primary" });
    await nav.getByRole("button", { name: "Capture a quote", exact: true }).click();

    const sheet = page.getByRole("dialog", { name: "Capture a quote" });
    await expect(sheet).toBeVisible();

    const typeInstead = sheet.getByRole("button", { name: "Type instead" });
    if (await typeInstead.isVisible()) {
      await typeInstead.click();
    }

    await sheet.getByLabel("Quote").fill("Every deploy takes forty minutes of waiting.");
    await sheet.getByRole("button", { name: "File quote" }).click();

    await expect(sheet).toBeHidden();

    await nav.getByRole("button", { name: "Records", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Records", exact: true })).toBeVisible();
    await page.getByRole("button", { name: "spoken capture" }).click();
    await expect(page.getByText("Every deploy takes forty minutes of waiting.")).toBeVisible();
  });

  test("keeps the bottom bar off the desktop shell", async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await openStudio(page);

    await expect(page.getByRole("navigation", { name: "Primary" })).toHaveCount(0);
  });
});
