import { expect, test, type Page } from "@playwright/test";

import {
  assistantReplies,
  COMPOSER,
  openLens,
  openStudio,
  sendMessage,
  waitForStudioReady,
} from "../helpers";

/**
 * #1286, step 7: with no sidecar, the browser assistant pauses on an acting
 * tool the same way the sidecar does.
 *
 * The gate is derived from the tool contract, not hand-kept in the browser, so
 * this spec proves the whole path end to end: an outcome seeded in the browser
 * store, a model endpoint that asks to delete it, the approval card, a refusal
 * — and the outcome still there after a reload. The endpoint is stubbed with
 * the SSE tool-call shape the orchestrator's own tests use; the first round
 * asks for `delete_outcome`, later rounds answer in prose.
 */

const JOB = "Get a service from commit to production";
const STATEMENT = "Minimize the time it takes to rotate deployment secrets";
/** The browser store the BFF owns (`bff/store/migrations.ts`). */
const CANVAS_DB = "agentic-odi-studio";
/**
 * A same-origin private endpoint. Private hosts need no API key to count as
 * configured, and same-origin keeps the stubbed responses clear of CORS.
 */
const ENDPOINT = "http://127.0.0.1:4173/v1";
/** What the stubbed endpoint says in prose once the call was declined. */
const DECLINED_REPLY = "Understood — leaving it in place.";

/**
 * Page errors are collected per test, as in `no-sidecar.spec.ts`: a caught
 * fetch failure is not a `pageerror`, and neither may happen here.
 */
let pageErrors: string[] = [];

test.beforeEach(async ({ page }) => {
  pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error.message));
});

test.afterEach(() => {
  expect(pageErrors).toEqual([]);
});

/** Answer every API call the way a backend that is not there would. */
async function deadApi(page: Page): Promise<void> {
  await page.route("**/api/**", (route) =>
    route.fulfill({
      status: 503,
      contentType: "text/html",
      body: "Service Unavailable",
    }),
  );
}

/** Every row of one browser-store table, as plain `{id, name/statement}` pairs. */
async function storedRows(
  page: Page,
  store: "jobs" | "outcomes",
): Promise<Array<{ id: string; text: string }>> {
  return page.evaluate(
    async ({ dbName, storeName }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(dbName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      try {
        const rows = await new Promise<Record<string, unknown>[]>((resolve, reject) => {
          const transaction = db.transaction(storeName, "readonly");
          const request = transaction.objectStore(storeName).getAll();
          request.onsuccess = () => resolve(request.result as Record<string, unknown>[]);
          request.onerror = () => reject(request.error);
        });
        return rows.map((row) => ({
          id: String(row.id ?? ""),
          text: String(row.statement ?? row.name ?? ""),
        }));
      } finally {
        db.close();
      }
    },
    { dbName: CANVAS_DB, storeName: store },
  );
}

/** One SSE chunk in the shape the endpoint provider parses. */
function sseChunk(payload: Record<string, unknown>): string {
  return `data: ${JSON.stringify(payload)}\n\n`;
}

/**
 * Stub the configured endpoint: the first chat round asks to delete the seeded
 * outcome, every later round answers in prose. A models listing gets an empty
 * list, which the settings panel already tolerates.
 */
async function stubEndpoint(page: Page, outcomeId: string): Promise<void> {
  let chatRounds = 0;
  await page.route("**/v1/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/models")) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ object: "list", data: [] }),
      });
      return;
    }
    chatRounds += 1;
    const body =
      chatRounds === 1
        ? sseChunk({
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: "call_delete_outcome",
                      function: {
                        name: "delete_outcome",
                        arguments: JSON.stringify({ outcome_id: outcomeId }),
                      },
                    },
                  ],
                },
              },
            ],
          }) + "data: [DONE]\n\n"
        : sseChunk({
            choices: [{ delta: { content: DECLINED_REPLY } }],
          }) + "data: [DONE]\n\n";
    await route.fulfill({
      status: 200,
      contentType: "text/event-stream",
      body,
    });
  });
}

test("declining the deletion keeps the outcome, across a reload", async ({ page }) => {
  await deadApi(page);
  await openStudio(page);

  // Seed a job and an outcome by hand, the way `no-sidecar.spec.ts` does, and
  // wait on the browser store rather than on a sidecar receipt.
  const composer = page.getByRole("textbox", { name: COMPOSER });
  await composer.fill("/jobmap");
  await page.getByRole("listbox", { name: /commands/i }).getByRole("option", { name: /^\/jobmap/ }).click();
  await page.getByRole("button", { name: "Capture what you know" }).click();
  const panel = openLens(page);
  await expect(panel).toBeVisible();
  await panel.getByLabel("Job name").fill(JOB);
  await panel.getByRole("button", { name: "Add job" }).click();
  await panel.getByLabel("Desired outcome").fill(STATEMENT);
  await panel.getByRole("button", { name: "Record outcome" }).click();
  await expect
    .poll(async () => (await storedRows(page, "outcomes")).map((row) => row.text))
    .toContain(STATEMENT);
  const outcomeId = (await storedRows(page, "outcomes"))[0].id;
  expect(outcomeId).not.toBe("");

  // The capture lens is still open over the composer, where the next command
  // is typed — close it first, or the fill waits on a covered textbox.
  await openLens(page)
    .getByRole("button", { name: /^(Back to conversation|Close workspace view)$/ })
    .click();
  await expect(composer).toBeVisible();

  // Point the assistant at the stubbed endpoint, saved field by field the way
  // a person saves it: each field commits on blur.
  await stubEndpoint(page, outcomeId);
  await composer.fill("/settings");
  await composer.press("Enter");
  await expect(openLens(page)).toBeVisible();
  const baseUrl = page.locator("#base-url");
  await baseUrl.fill(ENDPOINT);
  await baseUrl.press("Tab");
  await expect(baseUrl).toHaveValue(ENDPOINT);
  const modelName = page.locator("#model-name");
  await modelName.fill("consent-stub");
  await modelName.press("Tab");
  await expect(modelName).toHaveValue("consent-stub");
  await openLens(page)
    .getByRole("button", { name: /^(Back to conversation|Close workspace view)$/ })
    .click();

  // Ask for the deletion. The stub answers with a `delete_outcome` tool call,
  // which the contract-derived gate must pause on before anything runs.
  await sendMessage(page, `Delete the outcome "${STATEMENT}" please`);
  const card = page.getByRole("group", { name: "Permission needed" });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Allow the assistant to delete the outcome?");
  // The gate was announced before anything ran: the outcome is still stored.
  await expect
    .poll(async () => (await storedRows(page, "outcomes")).map((row) => row.text))
    .toContain(STATEMENT);

  // Refuse: "Don't allow" opens the optional reason, "Send refusal" answers.
  await card.getByRole("button", { name: "Don't allow" }).click();
  await card.getByRole("button", { name: "Send refusal" }).click();
  await expect(assistantReplies(page).last()).toContainText("leaving it in place");

  // And it stays: a reload reads the same browser store.
  await page.reload();
  await waitForStudioReady(page);
  await expect
    .poll(async () => (await storedRows(page, "outcomes")).map((row) => row.text))
    .toContain(STATEMENT);
});
