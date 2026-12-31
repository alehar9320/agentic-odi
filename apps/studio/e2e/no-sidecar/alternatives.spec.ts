import { expect, test, type Page } from "@playwright/test";

import { openLens, openStudio, rail, waitForStudioReady } from "../helpers";

/**
 * #1289 step 8: a browser-only Studio keeps recorded alternatives and
 * outcome links in IndexedDB and shows them on the outcome detail card after
 * a reload, with no sidecar running.
 */

const JOB = "Get a service from commit to production";
const STATEMENT = "Minimize the time it takes to rotate deployment secrets";
const ALT_NAME = "Renewal spreadsheet";
const JOB_ID = "job-alternatives-e2e";
const OUTCOME_ID = "outcome-alternatives-e2e";
const ALTERNATIVE_ID = "alternative-alternatives-e2e";
/** The browser store the BFF owns (`bff/store/migrations.ts`). */
const CANVAS_DB = "agentic-odi-studio";
/** Pinned so seeded rows and the app agree on the profile's workspace. */
const WORKSPACE = "e2e-alternatives-workspace";
const WORKSPACE_KEY = "studio.workspace.id";

/** Answer every API call the way a dead reverse proxy would. */
async function deadApi(page: Page): Promise<void> {
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 503, contentType: "text/html", body: "Service Unavailable" }),
  );
}

/**
 * Seed a job, a scored outcome, an alternative, and its adequacy link into the
 * local IndexedDB store the BFF owns.
 */
async function seedAlternatives(page: Page): Promise<void> {
  await page.evaluate(
    async ({ dbName, workspace, jobId, outcomeId, alternativeId, job, statement, altName }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const now = new Date().toISOString();
      const owned = { workspace_id: workspace, created_by: "local", updated_by: "local" };
      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(
            ["jobs", "outcomes", "alternatives", "alternative_links"],
            "readwrite",
          );
          transaction.objectStore("jobs").put({
            ...owned,
            id: jobId,
            name: job,
            description: "",
            seq: 1,
            created_at: now,
            updated_at: now,
          });
          transaction.objectStore("outcomes").put({
            ...owned,
            id: outcomeId,
            job_id: jobId,
            step_id: null,
            statement,
            importance: 9,
            satisfaction: 2,
            opportunity_score: 16,
            seq: 2,
            created_at: now,
            updated_at: now,
          });
          transaction.objectStore("alternatives").put({
            ...owned,
            id: alternativeId,
            job_id: jobId,
            name: altName,
            kind: "workaround",
            notes: "Rebuilt manually before deploys",
            source_kind: "customer",
            seq: 3,
            created_at: now,
            updated_at: now,
          });
          transaction.objectStore("alternative_links").put({
            ...owned,
            outcome_id: outcomeId,
            alternative_id: alternativeId,
            adequacy: 3,
            usage_n: 5,
            note: "Painful but familiar",
            seq: 4,
            created_at: now,
            updated_at: now,
          });
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
        });
      } finally {
        db.close();
      }
    },
    {
      dbName: CANVAS_DB,
      workspace: WORKSPACE,
      jobId: JOB_ID,
      outcomeId: OUTCOME_ID,
      alternativeId: ALTERNATIVE_ID,
      job: JOB,
      statement: STATEMENT,
      altName: ALT_NAME,
    },
  );
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [WORKSPACE_KEY, WORKSPACE] as const,
  );
});

test("shows recorded alternatives on the outcome detail card after reload without a sidecar", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await deadApi(page);
  await openStudio(page);
  await seedAlternatives(page);
  await page.reload();
  await waitForStudioReady(page);

  await rail(page)
    .getByRole("button", { name: /^Where to focus,/ })
    .click();
  const landscape = openLens(page);
  await expect(landscape).toBeVisible();

  await landscape.getByRole("button", { name: new RegExp(`^${OUTCOME_ID},`) }).click();

  await expect(landscape).toContainText("Existing solution: yes — a solution is recorded.");
  await expect(landscape).toContainText(`${ALT_NAME} (workaround, adequacy 3), n=5`);

  // Selecting an outcome opens the peek detail overlay over the landscape;
  // Escape dismisses the overlay while keeping the landscape open.
  await page.keyboard.press("Escape");

  const workaroundFacet = landscape.getByRole("checkbox", { name: "Only Workaround" });
  await expect(workaroundFacet).toBeEnabled();
  await workaroundFacet.check();
  await expect(landscape).toContainText(STATEMENT);

  expect(pageErrors).toEqual([]);
});
