import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";
import { openStudio, sendMessage } from "./helpers";

/**
 * The two-turn score flow in the browser (issue #341): the stream opens a plan,
 * the card answers or skips it, and the resolve route receives the person's
 * response. The chat stream and resolve route are stubbed so the spec controls
 * the plan state; the card, keyboard path, and context wiring are the real app.
 */

const STATEMENT = "Minimize the time it takes to file a claim";
const QUESTIONS = [
  "Who feels this problem most sharply, and when does it bite?",
  "What workaround do they use today instead?",
  "What does that workaround cost them in time or money?",
];

function planFor(id: string): Record<string, unknown> {
  const now = new Date();
  const expires = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  return {
    id,
    conversation_id: "c-score",
    statement: STATEMENT,
    job_id: "JOB-1",
    importance: 8.6,
    satisfaction: 4.9,
    questions: QUESTIONS,
    status: "open",
    answers: [],
    skips: [],
    skip_reason: null,
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
    expires_at: expires.toISOString(),
  };
}

function frame(event: string, data: Record<string, unknown>): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}

async function stubScorePlan(page: Page, plan: Record<string, unknown>): Promise<void> {
  await page.route("**/api/chat", async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }
    const body = [
      frame("conversation", { id: "c-score" }),
      frame("score_plan", plan),
      frame("message", { content: "Three questions before I record that score." }),
    ].join("");
    await route.fulfill({ status: 200, contentType: "text/event-stream", body });
  });
  await page.route(`**/api/score-plans/${String(plan.id)}`, async (route) => {
    if (route.request().method() !== "POST") {
      await route.fallback();
      return;
    }
    const payload = route.request().postDataJSON() as {
      answers?: string[];
      skip_reason?: string;
    };
    const resolved = payload.skip_reason
      ? {
          ...plan,
          status: "skipped",
          skip_reason: payload.skip_reason,
          skips: QUESTIONS.map((question) => ({
            question,
            reason: payload.skip_reason,
          })),
        }
      : { ...plan, status: "answered", answers: payload.answers };
    await route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ plan: resolved }),
    });
  });
}

test("answers the score questions and resolves the plan", async ({ page }) => {
  const plan = planFor("plan-answer");
  await openStudio(page);
  await stubScorePlan(page, plan);

  await sendMessage(page, "Score this claim outcome.");
  await expect(page.getByRole("heading", { name: STATEMENT })).toBeVisible();
  await expect(page.getByText(/not recorded/i)).toBeVisible();

  const answers = ["Claims reps", "Email threads and a spreadsheet", "40 minutes each"];
  for (const [index, question] of QUESTIONS.entries()) {
    await page.getByLabel(question).fill(answers[index]);
  }
  const posted = page.waitForRequest(
    (request) =>
      request.url().endsWith(`/api/score-plans/${String(plan.id)}`) &&
      request.method() === "POST",
  );
  await page.getByRole("button", { name: "Record score" }).click();

  expect((await posted).postDataJSON()).toEqual({ answers });
  await expect(page.getByText(/answers recorded/i)).toBeVisible();
});

test("requires a reason to skip and resolves the plan", async ({ page }) => {
  const plan = planFor("plan-skip");
  await openStudio(page);
  await stubScorePlan(page, plan);

  await sendMessage(page, "Score this claim outcome.");
  await expect(page.getByRole("heading", { name: STATEMENT })).toBeVisible();

  await page.getByRole("button", { name: "Skip" }).click();
  await expect(
    page.getByText("What would you need to believe this instead?"),
  ).toBeVisible();
  await page.getByRole("button", { name: "Skip" }).click();
  await expect(page.getByRole("alert")).toContainText(/skip needs a reason/i);

  const reason = "No customer access this week";
  await page.getByLabel("Why are you skipping?").fill(reason);
  const posted = page.waitForRequest(
    (request) =>
      request.url().endsWith(`/api/score-plans/${String(plan.id)}`) &&
      request.method() === "POST",
  );
  await page.getByRole("button", { name: "Skip" }).click();

  expect((await posted).postDataJSON()).toEqual({ skip_reason: reason });
  await expect(page.getByText(`Skipped: ${reason}`)).toBeVisible();
});
