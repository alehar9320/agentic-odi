import { expect, test } from "../fixtures";

import { COMPOSER, openStudio, openLens } from "../helpers";

/**
 * #1295: a hosted page's own content-security policy refuses a model provider
 * the person configured, and the Studio names the cause instead of failing
 * silently.
 *
 * The blocking behaviour is the browser's, not the app's, so the test gives the
 * document the Worker's policy (`infra/cloudflare/worker.ts`) and then makes the
 * request the chat would make. Chromium refuses it before the network and fires
 * a real `securitypolicyviolation`, which is exactly what the Studio listens for.
 */

/** A provider the curated list does not cover. */
const ENDPOINT = "https://example-llm.invalid/v1";

/** The Worker's policy, whose `connect-src` does not include `ENDPOINT`. */
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "connect-src 'self' https://api.openai.com",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

/** The one sentence the Studio owes a person when its own policy says no. */
const SENTENCE = /This page's security policy can only call approved model providers\./;

test.describe("a host policy that refuses the configured provider", () => {
  test("names the cause in chat and in Settings, and keeps local work available", async ({
    page,
    context,
  }) => {
    // A browser takes its policy from the document response, so the shell is
    // served with the header the Worker serves in production.
    await context.route(
      (url) => url.pathname === "/" || url.pathname === "/index.html",
      async (route) => {
        const response = await route.fetch();
        await route.fulfill({
          status: response.status(),
          body: await response.body(),
          headers: { ...response.headers(), "content-security-policy": CSP },
        });
      },
    );

    await openStudio(page);

    // Configure the provider the way a person does: Settings writes the same
    // value the chat later calls, so the refusal cannot be matched to a
    // different endpoint than the one on screen.
    const composer = page.getByRole("textbox", { name: COMPOSER });
    await composer.fill("/settings");
    await composer.press("Enter");
    const baseUrl = page.getByLabel("Base URL");
    await baseUrl.fill(ENDPOINT);
    await baseUrl.press("Tab");
    await expect(baseUrl).toHaveValue(ENDPOINT);

    // Settings opens on Model; the capability list lives in Connections, one
    // click away through the index.
    await page
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Connections", exact: true })
      .click();

    // The request the chat would make to that endpoint. The policy refuses it
    // before the network and the browser reports the violation.
    await page.evaluate(async (endpoint) => {
      try {
        await fetch(`${endpoint}/chat/completions`, { method: "POST" });
      } catch {
        /* refused before the request was sent */
      }
    }, ENDPOINT);

    // Settings: the capability list says what happened beside the model. The
    // panel opens one named section at a time, and the capabilities live in
    // Connections, one click away through the index.
    await page
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Connections", exact: true })
      .click();
    await expect(page.getByRole("listitem").filter({ hasText: SENTENCE })).toBeVisible();
    // Only the model was refused. Local data still answers.
    await expect(
      page.getByRole("listitem").filter({ hasText: /^Local canvas data/ }),
    ).toContainText("available");

    // Chat: the same sentence beside the composer, where the person asked.
    await openLens(page).getByRole("button", { name: /^(Back to conversation|Close workspace view)$/ }).click();
    await expect(page.getByText(SENTENCE).first()).toBeVisible();
  });
});
