import { expect, test, type Page } from "@playwright/test";

import { lens, openStudio, rail, waitForStudioReady } from "../helpers";

/**
 * #1291 step 7: a browser-only Studio derives segments from the device's own
 * scored outcomes, proposes the implied strategy, and keeps the proposal across
 * a reload with no sidecar running.
 */

const JOB_ID = "job-segments-e2e";
const STEP_TIME_ID = "step-time-e2e";
const STEP_ERRORS_ID = "step-errors-e2e";
const JOB_NAME = "Renew customer contracts";
/** The browser store the BFF owns (`bff/store/migrations.ts`). */
const CANVAS_DB = "agentic-odi-studio";
/** Pinned so seeded rows and the app agree on the profile's workspace. */
const WORKSPACE = "e2e-segments-workspace";
const WORKSPACE_KEY = "studio.workspace.id";

/** Answer every API call the way a dead reverse proxy would. */
async function deadApi(page: Page): Promise<void> {
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 503, contentType: "text/html", body: "Service Unavailable" }),
  );
}

/**
 * Seed a job, two steps, and four scored outcomes (two underserved on step 1,
 * two served on step 2) into the local IndexedDB store so segmentation forms
 * segments and `Propose the path` recommends a differentiated strategy.
 */
async function seedScoredOutcomes(page: Page): Promise<void> {
  await page.evaluate(
    async ({ dbName, workspace, jobId, jobName, stepTimeId, stepErrorsId }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const now = new Date().toISOString();
      const owned = { workspace_id: workspace, created_by: "local", updated_by: "local" };
      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(["jobs", "steps", "outcomes"], "readwrite");
          transaction.objectStore("jobs").put({
            ...owned,
            id: jobId,
            name: jobName,
            description: "Renew contracts without manual rework",
            seq: 1,
            created_at: now,
            updated_at: now,
          });
          transaction.objectStore("steps").put({
            ...owned,
            id: stepTimeId,
            job_id: jobId,
            name: "Complete the renewal",
            order: 1,
            seq: 2,
            created_at: now,
            updated_at: now,
          });
          transaction.objectStore("steps").put({
            ...owned,
            id: stepErrorsId,
            job_id: jobId,
            name: "Verify the contract",
            order: 2,
            seq: 3,
            created_at: now,
            updated_at: now,
          });
          const outcomes = [
            {
              id: "outcome-seg-1",
              step_id: stepTimeId,
              statement: "Minimize the time to complete the renewal when the contract ends",
              importance: 9,
              satisfaction: 2,
              opportunity_score: 16,
              seq: 4,
            },
            {
              id: "outcome-seg-2",
              step_id: stepTimeId,
              statement: "Minimize the time to complete the renewal while the team is remote",
              importance: 8,
              satisfaction: 1,
              opportunity_score: 15,
              seq: 5,
            },
            {
              id: "outcome-seg-3",
              step_id: stepErrorsId,
              statement: "Minimize the errors in the renewal when the contract ends",
              importance: 5,
              satisfaction: 7,
              opportunity_score: 5,
              seq: 6,
            },
            {
              id: "outcome-seg-4",
              step_id: stepErrorsId,
              statement: "Minimize the errors in the renewal while the team is remote",
              importance: 3,
              satisfaction: 8,
              opportunity_score: 3,
              seq: 7,
            },
          ];
          for (const outcome of outcomes) {
            transaction.objectStore("outcomes").put({
              ...owned,
              ...outcome,
              job_id: jobId,
              created_at: now,
              updated_at: now,
            });
          }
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
      jobName: JOB_NAME,
      stepTimeId: STEP_TIME_ID,
      stepErrorsId: STEP_ERRORS_ID,
    },
  );
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [WORKSPACE_KEY, WORKSPACE] as const,
  );
});

test("derives segments, proposes a strategy, and persists it across reload without a sidecar", async ({
  page,
}) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await deadApi(page);
  await openStudio(page);
  await seedScoredOutcomes(page);
  await page.reload();
  await waitForStudioReady(page);

  await rail(page)
    .getByRole("button", { name: /^Who this is for,/ })
    .click();
  const segmentsLens = lens(page, "Who this is for");
  await expect(segmentsLens).toBeVisible();

  await expect(segmentsLens.getByRole("article", { name: /^Segment:/ }).first()).toBeVisible();
  await expect(segmentsLens).toContainText("Underserved");

  await segmentsLens.getByRole("button", { name: "Propose the path" }).click();

  await expect(segmentsLens.getByRole("article", { name: "Differentiated strategy" })).toBeVisible();
  await expect(segmentsLens).toContainText("Paths this beat");

  await page.reload();
  await waitForStudioReady(page);

  await rail(page)
    .getByRole("button", { name: /^Who this is for,/ })
    .click();
  const reloadedLens = lens(page, "Who this is for");
  await expect(reloadedLens).toBeVisible();
  await expect(reloadedLens.getByRole("article", { name: /^Segment:/ }).first()).toBeVisible();
  await expect(reloadedLens.getByRole("article", { name: "Differentiated strategy" })).toBeVisible();

  expect(pageErrors).toEqual([]);
});
