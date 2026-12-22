import { expect, test, type Page } from "@playwright/test";

import { COMPOSER, openLens, openStudio, rail, waitForStudioReady } from "../helpers";

/**
 * #1292: a browser-only user with no sidecar can share a read-only landscape
 * snapshot in the URL fragment (`/shared#s=…`).
 *
 * The sender builds a small canvas with `/api/**` unreachable, clicks Share,
 * copies the generated URL-fragment link, and opens it in a fresh browser
 * context where `/api/**` is also aborted. The reader sees the landscape
 * read-only with zero API requests.
 */

const JOB = "Get a service from commit to production";
const STATEMENT = "Minimize the time it takes to rotate deployment secrets";
const CANVAS_DB = "agentic-odi-studio";

async function stored(
  page: Page,
  store: "jobs" | "outcomes",
  field: "name" | "statement",
): Promise<string[]> {
  return page.evaluate(
    async ({ dbName, storeName, fieldName }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise<string[]>((resolve, reject) => {
          const transaction = db.transaction(storeName, "readonly");
          const request = transaction.objectStore(storeName).getAll();
          request.onsuccess = () =>
            resolve(
              (request.result as Record<string, unknown>[]).map((row) =>
                String(row[fieldName] ?? ""),
              ),
            );
          request.onerror = () => reject(request.error);
        });
      } finally {
        db.close();
      }
    },
    { dbName: CANVAS_DB, storeName: store, fieldName: field },
  );
}

test("shares a read-only landscape snapshot in the URL fragment with no sidecar", async ({
  browser,
  context,
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.route("**/api/**", (route) => route.abort("connectionrefused"));

  await openStudio(page);

  const composer = page.getByRole("textbox", { name: COMPOSER });
  await composer.fill("/jobmap");
  const palette = page.getByRole("listbox", { name: /commands/i });
  await expect(palette).toBeVisible();
  await palette.getByRole("option", { name: /^\/jobmap/ }).click();
  await page.getByRole("button", { name: "Capture what you know" }).click();

  const panel = openLens(page);
  await expect(panel).toBeVisible();

  await panel.getByLabel("Job name").fill(JOB);
  await panel.getByRole("button", { name: "Add job" }).click();

  await panel.getByLabel("Desired outcome").fill(STATEMENT);
  await panel.getByRole("button", { name: "Record outcome" }).click();

  await expect.poll(async () => await stored(page, "jobs", "name")).toContain(JOB);
  await expect.poll(async () => await stored(page, "outcomes", "statement")).toContain(STATEMENT);

  await page.reload();
  await waitForStudioReady(page);
  await expect(rail(page)).toBeVisible();

  await rail(page)
    .getByRole("button", { name: /^Where to focus,/ })
    .click();
  const landscape = openLens(page);
  await expect(landscape).toBeVisible();
  await expect(landscape).toContainText(STATEMENT);

  await landscape.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Share a read-only link" });
  await expect(dialog).toBeVisible();
  await expect(
    dialog.getByText("Anyone with the link can read this copy. It won't update when you edit."),
  ).toBeVisible();

  const urlInput = dialog.getByLabel("Shareable link");
  await expect(urlInput).toHaveValue(/\/shared#s=v1\./);
  await dialog.getByRole("button", { name: /copy link/i }).click();

  const sharedUrl = await page.evaluate(() => navigator.clipboard.readText());
  expect(sharedUrl).toMatch(/\/shared#s=v1\./);

  const readerContext = await browser.newContext();
  const readerPage = await readerContext.newPage();
  const readerErrors: string[] = [];
  readerPage.on("pageerror", (error) => readerErrors.push(error.message));

  const apiRequests: string[] = [];
  await readerPage.route("**/api/**", (route) => {
    apiRequests.push(route.request().url());
    return route.abort("connectionrefused");
  });

  await readerPage.goto(sharedUrl);
  await expect(readerPage.getByRole("heading", { name: "Opportunity landscape" })).toBeVisible();
  await expect(
    readerPage.getByText("This is a copy of the landscape. It won't update when the sender edits."),
  ).toBeVisible();
  await expect(readerPage.getByText(STATEMENT)).toBeVisible();

  // Read-only: no workspace controls or API requests.
  await expect(readerPage.getByRole("textbox")).toHaveCount(0);
  await expect(readerPage.getByRole("button", { name: /share|edit|save|delete/i })).toHaveCount(0);
  expect(apiRequests).toEqual([]);
  expect(readerErrors).toEqual([]);

  await readerContext.close();
  expect(pageErrors).toEqual([]);
});
