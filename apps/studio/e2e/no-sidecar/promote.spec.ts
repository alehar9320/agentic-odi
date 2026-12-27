import { expect, test, type Page } from "@playwright/test";

import { openLens, openStudio, rail, waitForStudioReady } from "../helpers";

/**
 * #1287 step 7: a browser-only Studio can turn a customer quote into a scored
 * outcome.
 *
 * The sidecar-backed suite seeds evidence through `/api/evidence`; here there
 * is no backend to seed through, so the quote is written straight into the
 * browser store the BFF owns (`bff/store/migrations.ts`) and the promotion
 * itself is driven through the product — the same button, form, and scores a
 * person uses. What is under test is that the local write path produces the
 * outcome, shows it on the landscape, and keeps it across a reload.
 */

const JOB = "Get a service from commit to production";
const STATEMENT = "Minimize the time it takes to rotate deployment secrets";
const QUOTE = "Rotating secrets takes a whole afternoon and we get it wrong.";
const JOB_ID = "job-promote-e2e";
const EVIDENCE_ID = "evidence-promote-e2e";
/** The browser store the BFF owns (`bff/store/migrations.ts`). */
const CANVAS_DB = "agentic-odi-studio";
/** Pinned so a seeded row and the app agree on the profile's workspace. */
const WORKSPACE = "e2e-promote-workspace";
const WORKSPACE_KEY = "studio.workspace.id";

/** Answer every API call the way a dead reverse proxy would. */
async function deadApi(page: Page): Promise<void> {
  await page.route("**/api/**", (route) =>
    route.fulfill({ status: 503, contentType: "text/html", body: "Service Unavailable" }),
  );
}

/**
 * Write the job and the quote the person already has into the browser store.
 *
 * This is the no-sidecar stand-in for "add evidence": the app has no local
 * import route, so the record enters the same IndexedDB table the BFF reads.
 * Every ownership field is filled because `localDataService` writes them, and
 * the workspace is the one the page was told to use.
 */
async function seedEvidence(page: Page): Promise<void> {
  await page.evaluate(
    async ({ dbName, workspace, jobId, evidenceId, job, quote }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const now = new Date().toISOString();
      const owned = { workspace_id: workspace, created_by: "local", updated_by: "local" };
      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(["jobs", "evidence"], "readwrite");
          transaction.objectStore("jobs").put({
            ...owned,
            id: jobId,
            name: job,
            description: "",
            seq: 1,
            created_at: now,
            updated_at: now,
          });
          transaction.objectStore("evidence").put({
            ...owned,
            id: evidenceId,
            source_name: "interview",
            source_kind: "interview",
            name: "Interview note",
            content: quote,
            url: null,
            job_id: jobId,
            step_id: null,
            outcome_id: null,
            confidence: "verified",
            seq: 2,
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
      evidenceId: EVIDENCE_ID,
      job: JOB,
      quote: QUOTE,
    },
  );
}

/** The statement of every outcome in the browser store. */
async function storedOutcomes(page: Page): Promise<string[]> {
  return page.evaluate(
    async ({ dbName }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        return await new Promise<string[]>((resolve, reject) => {
          const transaction = db.transaction("outcomes", "readonly");
          const request = transaction.objectStore("outcomes").getAll();
          request.onsuccess = () =>
            resolve(
              (request.result as Record<string, unknown>[]).map((row) =>
                String(row.statement ?? ""),
              ),
            );
          request.onerror = () => reject(request.error);
        });
      } finally {
        db.close();
      }
    },
    { dbName: CANVAS_DB },
  );
}

test.beforeEach(async ({ page }) => {
  await page.addInitScript(
    ([key, value]) => window.localStorage.setItem(key, value),
    [WORKSPACE_KEY, WORKSPACE] as const,
  );
});

test("promotes a quote to a scored outcome and keeps it across a reload", async ({ page }) => {
  const pageErrors: string[] = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));

  await deadApi(page);
  // The first load creates the store at its current version; seeding after it
  // lands means the object stores already exist.
  await openStudio(page);
  await seedEvidence(page);
  await page.reload();
  await waitForStudioReady(page);

  // The evidence the person brought is on the board, unlinked to any outcome.
  await rail(page)
    .getByRole("button", { name: /What customers said/i })
    .click();
  const evidenceLens = openLens(page);
  await expect(evidenceLens).toBeVisible();
  await expect(evidenceLens).toContainText(QUOTE);

  // Promote it: the by-hand path a browser-only studio has to offer.
  await evidenceLens
    .getByRole("button", { name: /Turn Interview note into an outcome/i })
    .click();
  const form = evidenceLens.getByRole("form", { name: /Promote Interview note to an outcome/i });
  await expect(form).toBeVisible();
  await form.getByLabel("Desired outcome").fill(STATEMENT);
  await form.getByLabel(/^Importance/).fill("8");
  await form.getByLabel(/^Current satisfaction/).fill("3");
  await form.getByRole("button", { name: "Save outcome" }).click();

  // The write landed in the browser store, not in a sidecar.
  await expect.poll(async () => await storedOutcomes(page)).toContain(STATEMENT);
  await expect(evidenceLens).toContainText("Supports");
  await expect(evidenceLens).toContainText(STATEMENT);

  // And the outcome is on the landscape, where a person looks for it.
  await rail(page)
    .getByRole("button", { name: /^Where to focus,/ })
    .click();
  const landscape = openLens(page);
  await expect(landscape).toBeVisible();
  await expect(landscape).toContainText(STATEMENT);

  // A reload reads the same store back; nothing lived only in memory.
  await page.reload();
  await waitForStudioReady(page);
  await rail(page)
    .getByRole("button", { name: /^Where to focus,/ })
    .click();
  await expect(openLens(page)).toContainText(STATEMENT);

  expect(pageErrors).toEqual([]);
});
