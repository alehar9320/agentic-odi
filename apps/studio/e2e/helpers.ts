import { expect, type APIRequestContext, type Page } from "@playwright/test";

/**
 * Shared helpers for the Living Studio end-to-end suite.
 *
 * Every locator in this suite binds to what a user perceives — a role, a label,
 * or visible text. The Studio exposes enough accessible names for that, so no
 * `data-testid` attributes are needed in the application.
 *
 * Two consequences are load-bearing, and both were learned the hard way (#1118):
 *
 *   - A locator that also requires a CSS class (`.lens`, `.message--assistant`)
 *     reports "not visible" when a class moves, which names the symptom and not
 *     the promise the test was making.
 *   - A locator that asserts an attribute the shell happens to set
 *     (`aria-label` on the docked lens, which uses `aria-labelledby` instead)
 *     passes on one viewport and fails on the other.
 *
 * So: role, label, visible text, or an ARIA role selector where composition
 * needs one. The only structural handles left are the pre-JavaScript shell —
 * which has no roles by definition, because it paints before any script runs.
 */

/** The composer the user types into. */
export const COMPOSER = "Message the studio";

/** The transcript of the conversation. */
export const CONVERSATION = "Conversation";

/**
 * How long the shell may take to become interactive before the boot is called
 * broken. It is generous on purpose: this is the budget for a cold CI runner
 * serving a production build, not for an assertion about app speed.
 */
const READY_TIMEOUT_MS = 15_000;

/**
 * How long to wait for the connector suggestion before deciding a fresh studio
 * is not offering one. The offer renders with the studio's first paint rather
 * than on a timer, so this is a settle window for a slow boot, not a sleep that
 * every test pays.
 */
const SUGGESTION_SETTLE_MS = 2_000;

/**
 * Open the Studio with the first-run wizard, guided tour, and setup
 * conversation out of the way, and the desktop navigation drawer open.
 *
 * The wizard is a full-screen modal that auto-opens on a fresh browser, the
 * guided tour is a manual Studio menu entry that would still overlay the
 * surfaces under test once opened, the setup conversation replaces the chat
 * until the Studio has a context, and the desktop drawer defaults to collapsed
 * on a fresh browser. None of those are what general workspace/a11y tests are
 * about, and they would hide or block the surfaces under test, so they are
 * switched off or seeded the way a QA engineer would: the tours through their
 * documented query flags and storage key, the setup conversation through
 * `studio.setupDismissed`, and the drawer through
 * `studio.layout.leftDrawerOpen`.
 *
 * A fresh studio with no connectors also offers one in a modal. That is real
 * product behavior, so it is dismissed the way a user would.
 *
 * `keepFirstRunDoor` leaves the stage's "start with you and your team" offer
 * standing, for a test that has to finish the context wizard itself. The
 * `firstRunWizard:off` flag still applies, so nothing auto-opens over it.
 */
export async function openStudio(
  page: Page,
  options: { keepFirstRunDoor?: boolean } = {},
): Promise<void> {
  const dismissSetup = !options.keepFirstRunDoor;
  await page.addInitScript((dismiss) => {
    if (dismiss) {
      window.localStorage.setItem("studio.setupDismissed", "1");
    }
    window.localStorage.setItem("studio.layout.leftDrawerOpen", "true");
    window.localStorage.setItem("studio.guidedTour.v1", "dismissed");
  }, dismissSetup);
  await page.goto("/?flags=firstRunWizard:off,guidedTour:off");
  await waitForStudioReady(page);
}

/**
 * Open a studio whose Quick tour is still on offer.
 *
 * `openStudio` switches the `guidedTour` flag off, which is what every spec
 * that never touches the tour wants: the menu item disappears, so the popover
 * cannot open over the thing under test. A spec that drives the tour itself has
 * to ask for the flag instead, and mark the stored tour dismissed so it starts
 * on the click rather than being treated as already seen.
 */
export async function openStudioForTour(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.localStorage.setItem("studio.setupDismissed", "1");
    window.localStorage.setItem("studio.layout.leftDrawerOpen", "true");
    window.localStorage.setItem("studio.guidedTour.v1", "dismissed");
  });
  await page.goto("/?flags=firstRunWizard:off");
  await waitForStudioReady(page);
}

/**
 * Wait until the app — not the document — is on screen.
 *
 * `#boot` is the shell that paints before any module loads, and React removes
 * it on mount. Waiting for the composer alone would accept the shell's own
 * composer-shaped placeholder if one is ever added; waiting for both is the
 * statement these tests mean: the application has taken over.
 *
 * An empty studio — which is every studio whose state the fixture just
 * cleared — opens the connector offer over the composer, and a modal hides
 * everything behind it, so the composer cannot be what we wait for first. The
 * offer is answered here, the way a person answers it, because it is part of
 * what "ready" means: a spec that had to remember to dismiss it itself is how
 * the offer ended up blocking a spec that forgot (#1118).
 */
export async function waitForStudioReady(page: Page): Promise<void> {
  await expect(page.locator("#boot")).toHaveCount(0, { timeout: READY_TIMEOUT_MS });

  const composer = page.getByRole("textbox", { name: COMPOSER });
  const deadline = Date.now() + READY_TIMEOUT_MS;

  // An offer can render after the first check, over the composer, and a
  // one-shot dismissal would then leave it open over everything the next
  // click touches. Answer it and wait again until the composer is what the
  // screen shows, inside the same budget as any other readiness wait.
  while (Date.now() < deadline) {
    if (await connectorSuggestion(page).isVisible().catch(() => false)) {
      await dismissConnectorSuggestion(page);
      continue;
    }
    if (await composer.isVisible().catch(() => false)) {
      // A late-rendering connector offer can cover the composer right after
      // the readiness check. Dismiss it now so every caller gets a clean
      // workspace instead of racing a dialog that appears a beat later.
      await dismissConnectorOffer(page);
      return;
    }
    await page.waitForTimeout(100);
  }
  // Fails with the composer's own message if the studio never became ready.
  await expect(composer).toBeVisible({ timeout: READY_TIMEOUT_MS });
}

/**
 * The connector suggestion dialog, whichever offer it is showing.
 *
 * It renders through the shared `Dialog` primitive (#1004), so its accessible
 * name is the offer's own title ("Connect a suggested system" for an agent
 * suggestion, "Give the studio something to read" for an empty studio). Match
 * the one action every offer carries instead of either title, so the locator
 * survives the copy changing.
 */
export function connectorSuggestion(page: Page) {
  return page
    .getByRole("dialog")
    .filter({ has: page.getByRole("button", { name: "Not now" }) });
}

/**
 * Wait out the connector offer's first render and dismiss it if it appears.
 *
 * A fresh studio can offer a system after the composer is already visible,
 * which covers the workspace and turns the next click into a click on a dialog.
 * The visual harness needs an unobstructed canvas before it opens a view or
 * the capture panel, so it waits for the offer to settle here rather than
 * racing it. Dismissing it once inline is not enough when it lands a beat
 * later, which is what a cold CI runner does.
 */
export async function settleStudioOffers(page: Page): Promise<void> {
  const started = Date.now();
  let lastDismissal = 0;
  while (Date.now() - started < 3_000) {
    if (await connectorSuggestion(page).isVisible().catch(() => false)) {
      await dismissConnectorSuggestion(page);
      lastDismissal = Date.now();
      continue;
    }
    if (lastDismissal !== 0) {
      if (Date.now() - lastDismissal >= 1_000) return;
    } else if (Date.now() - started >= 1_500) {
      return;
    }
    await page.waitForTimeout(100);
  }
}

/** Dismiss the connector offer when one is showing, waiting briefly for it
 * to surface. A fresh studio can offer a system a beat after boot, so this
 * gives it a short window to appear rather than missing it with an instant
 * check. */
export async function dismissConnectorOffer(page: Page): Promise<void> {
  const offered = await connectorSuggestion(page)
    .waitFor({ state: "visible", timeout: 500 })
    .then(
      () => true,
      () => false,
    );
  if (!offered) {
    return;
  }
  await dismissConnectorSuggestion(page);
}

/**
 * Dismiss the connector suggestion if a fresh studio is offering one. That is
 * real product behavior, so it is dismissed the way a person would.
 */
export async function dismissConnectorSuggestion(page: Page): Promise<void> {
  const suggestion = connectorSuggestion(page);
  // One bounded wait, then one decision. `isVisible()` alone reads the DOM at
  // whatever instant it is called and turns a slow boot into a dialog that
  // opens over the next click.
  const offered = await suggestion
    .waitFor({ state: "visible", timeout: SUGGESTION_SETTLE_MS })
    .then(
      () => true,
      () => false,
    );
  if (!offered) {
    return;
  }
  // The connector offer renders slightly after first paint. The guided tour
  // never opens by itself, so nothing overlays the offer here.
  await suggestion.getByRole("button", { name: "Not now" }).click();
  await expect(suggestion).toBeHidden();
}

/** The workbench rail — the list of views the user can open. */
export function rail(page: Page) {
  return page.getByRole("navigation", { name: "Your work" });
}

/**
 * The docked view (the "lens") that a rail item opens, by its accessible name.
 *
 * The docked lens is labelled with `aria-labelledby` and the mobile sheet with
 * `aria-label`; both resolve to the panel's title, so a role query is the one
 * handle that works in either shell — and it asserts the name a user hears
 * rather than the attribute a particular shell happens to write.
 */
export function lens(page: Page, name: string) {
  // Primary workspace views open in the center stage (`section[aria-labelledby]`,
  // role `region`); detail / side-by-side views dock in the right drawer
  // (`aside`, role `complementary`). Match either by its accessible title.
  return page
    .getByRole("region", { name, exact: true })
    .or(page.getByRole("complementary", { name, exact: true }));
}

/**
 * Whichever lens is open, without naming it.
 *
 * For assertions about the shell rather than the view — "close the lens",
 * "something opened" — where the caller does not know or care which panel it
 * is. Matches either the center-stage workspace or the right-hand drawer.
 */
export function openLens(page: Page) {
  return page
    .locator("#studio-workspace-stage")
    .or(
      page
        .getByRole("complementary")
        .filter({ has: page.getByRole("button", { name: "Close workspace view" }) }),
    );
}

/**
 * Every banner on screen.
 *
 * The banner is a Radix toast row, and Radix renders each toast twice: the row
 * a person sees and dismisses, and a visually hidden announcer that mirrors its
 * text for screen readers. Both carry `role="status"` (or `"alert"` when the
 * banner is urgent), so the role alone resolves to two elements and every
 * assertion on "the banner" fails strict mode. The row is the one with actions
 * in it; the announcer is text and nothing else.
 */
export function banners(page: Page) {
  return page
    .locator('[role="status"], [role="alert"]')
    .filter({ has: page.getByRole("button") });
}

/** Run one composer command, e.g. `/capture`, from the command palette. */
export async function runCommand(page: Page, command: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: COMPOSER });
  await composer.fill(command);
  await composer.press("Enter");
}

/**
 * Open the Capture-by-hand panel from the composer's command palette.
 *
 * The strip that used to offer this button was deleted with #507: a studio with
 * no model is working, not failing, so a supported state raises no notice. The
 * palette is the door that exists on an empty repository, where the rail does
 * not render yet.
 */
export async function openCapture(page: Page): Promise<void> {
  await runCommand(page, "/capture");
}

/** Send a message through the composer and wait for the reply to land. */
export async function sendMessage(page: Page, text: string): Promise<void> {
  const composer = page.getByRole("textbox", { name: COMPOSER });
  await composer.fill(text);
  await page.getByRole("button", { name: "Send message" }).click();
}

/**
 * The assistant replies in the transcript, oldest first.
 *
 * User messages, assistant replies, and notices are all `article` elements, so
 * the role alone does not separate them. The copy action does: it renders only
 * once a reply has finished streaming, which is exactly the set of replies this
 * suite waits for.
 */
export function assistantReplies(page: Page) {
  return page
    .getByRole("log", { name: CONVERSATION })
    .getByRole("article")
    .filter({ has: page.getByRole("button", { name: "Copy reply" }) });
}

/**
 * The text of the most recent assistant reply in the transcript.
 */
export async function lastReply(page: Page): Promise<string> {
  const reply = assistantReplies(page).last();
  await expect(reply).toBeVisible();
  return (await reply.innerText()).trim();
}

/**
 * Empty the repository so each test starts from a known canvas.
 *
 * The sidecar and its repository are shared by the whole run, so a test that
 * left data behind would change what the next one sees. Deleting a job
 * removes the steps and outcomes that belong to it, so clearing the jobs is
 * enough. A job that is already gone is not a failure — the fixture may run
 * twice for one file, and a retry inherits whatever the failed attempt left.
 */
export async function resetRepository(
  request: APIRequestContext,
  toolUrl = "",
): Promise<void> {
  const query = toolUrl ? `?mcp_url=${encodeURIComponent(toolUrl)}` : "";
  const response = await request.get(`/api/canvas${query}`);
  expect(response.ok(), `GET /api/canvas -> ${response.status()}`).toBeTruthy();
  const canvas = (await response.json()) as { jobs: { id: string }[] };

  for (const job of canvas.jobs) {
    const deleted = await request.delete(`/api/jobs/${encodeURIComponent(job.id)}${query}`);
    expect(
      deleted.ok() || deleted.status() === 404,
      `DELETE /api/jobs/${job.id} -> ${deleted.status()}`,
    ).toBeTruthy();
  }

  const evidenceResponse = await request.get(`/api/evidence${query}`);
  if (evidenceResponse.ok()) {
    const body = (await evidenceResponse.json()) as {
      result?: { id: string }[];
    };
    for (const record of body.result ?? []) {
      const deleted = await request.delete(
        `/api/evidence/${encodeURIComponent(record.id)}${query}`,
      );
      expect(
        deleted.ok() || deleted.status() === 404,
        `DELETE /api/evidence/${record.id} -> ${deleted.status()}`,
      ).toBeTruthy();
    }
  }
}

/**
 * Forget the conversation the Studio restores on boot.
 *
 * The app opens the most recent thread, so a spec that leaves one behind
 * changes what the next spec sees: a `/brief` command lands inside a stranger's
 * conversation, and the first-run hero never appears. Only `first-run.spec.ts`
 * used to clear this, which made every other spec depend on it having run
 * (#1118).
 */
async function resetMemory(request: APIRequestContext): Promise<void> {
  const response = await request.delete("/api/memory");
  expect(
    response.ok() || response.status() === 404,
    `DELETE /api/memory -> ${response.status()}`,
  ).toBeTruthy();
}

/**
 * Dismiss every signal the store raised.
 *
 * Signals outlive the jobs that produced them, so deleting the canvas does not
 * empty the catch-up inbox; a test that reads "1 unread" inherits yesterday's
 * bump. A backend without a signal inbox answers 404 and nothing needs clearing.
 */
async function resetSignals(request: APIRequestContext, toolUrl: string): Promise<void> {
  // Only unread signals can raise the bell, and the endpoint pages at 50 by
  // default, so ask for the whole unread set in one read.
  const query = [`unread_only=true`, "limit=1000"];
  if (toolUrl) {
    query.push(`mcp_url=${encodeURIComponent(toolUrl)}`);
  }
  const response = await request.get(`/api/signals?${query.join("&")}`);
  if (response.status() === 404) {
    return;
  }
  expect(response.ok(), `GET /api/signals -> ${response.status()}`).toBeTruthy();
  const body = (await response.json()) as { signals?: { id: string }[] } | { id: string }[];
  const signals = Array.isArray(body) ? body : (body.signals ?? []);

  for (const signal of signals) {
    const dismissed = await request.post(`/api/signals/${encodeURIComponent(signal.id)}/dismiss`, {
      // The route's only field: the passthrough backend needs a tool URL to
      // act on, and the local backend ignores it.
      data: { mcp_url: toolUrl },
    });
    expect(
      dismissed.ok() || dismissed.status() === 404,
      `POST /api/signals/${signal.id}/dismiss -> ${dismissed.status()}`,
    ).toBeTruthy();
  }
}

/**
 * Return the shared studio to the state a first visit finds.
 *
 * `e2e/fixtures.ts` runs this before every test, so no spec has to remember it
 * and no spec inherits another's writes.
 */
export async function resetStudioState(
  request: APIRequestContext,
  toolUrl = "",
): Promise<void> {
  await resetRepository(request, toolUrl);
  await resetMemory(request);
  await resetSignals(request, toolUrl);
}

export interface SeededOutcome {
  statement: string;
  importance: number;
  satisfaction: number;
}

/**
 * Put a job and its outcomes in the repository.
 *
 * The workbench rail only appears once the thread has produced something
 * worth looking at, so a test that exercises the rail needs real artifacts
 * behind it. Seeding through the API rather than the UI keeps the test about
 * the view it is actually checking.
 */
export async function seedOutcomes(
  request: APIRequestContext,
  outcomes: SeededOutcome[],
): Promise<string> {
  const job = await request.post("/api/jobs", {
    data: { name: "Deploy a service safely", description: "Platform engineers", mcp_url: "" },
  });
  expect(job.ok(), `POST /api/jobs -> ${job.status()}`).toBeTruthy();
  // The local backend answers with the artifact itself; the passthrough wraps
  // it in `result`. Accept either so the seed does not depend on the backend.
  const jobBody = (await job.json()) as { id?: string; result?: { id: string } };
  const jobId = jobBody.id ?? jobBody.result?.id;
  expect(jobId).toBeTruthy();

  for (const outcome of outcomes) {
    const created = await request.post("/api/outcomes", {
      data: { mcp_url: "", job_id: jobId, ...outcome },
    });
    expect(created.ok(), `POST /api/outcomes -> ${created.status()}`).toBeTruthy();
  }

  return jobId as string;
}
