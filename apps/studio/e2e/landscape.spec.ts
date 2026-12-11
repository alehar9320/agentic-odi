import { expect, test } from "./fixtures";

import { openStudio, rail, seedOutcomes } from "./helpers";

/**
 * The Opportunity Landscape is where scored outcomes are read. These tests
 * cover the parts a user relies on: the headline numbers, the score pills on
 * each card, and the filter that narrows the view to what is underserved.
 */

// Statements carry an execution context ("when ..."), which the repository's
// ODI format check requires before it will store an outcome.
const UNDERSERVED = {
  statement: "Minimize the time to deploy a service when releasing a hotfix",
  importance: 9.2,
  satisfaction: 3.1,
};
const SERVED = {
  statement: "Minimize the time to rotate expired tokens when credentials leak",
  importance: 8.0,
  satisfaction: 7.2,
};

test.describe("the opportunity landscape", () => {
  test("reports the number of jobs and outcomes", async ({ page, request }) => {
    await seedOutcomes(request, [UNDERSERVED, SERVED]);
    await openStudio(page);

    await rail(page).getByRole("button", { name: /^Where to focus,/ }).click();
    const landscape = page.getByRole("complementary", { name: "Where to focus" });
    await expect(landscape).toBeVisible();

    await expect(landscape.getByText("Jobs")).toBeVisible();
    // The metric label and the chart annotation share this text; the metric
    // label is the first match in the rail.
    await expect(landscape.getByText("Underserved (>10)").first()).toBeVisible();
    // Exact: the search label and map description also contain "outcomes".
    await expect(landscape.getByText("Outcomes", { exact: true })).toBeVisible();
  });

  test("labels an underserved outcome and a served one", async ({ page, request }) => {
    await seedOutcomes(request, [UNDERSERVED, SERVED]);
    await openStudio(page);

    await rail(page).getByRole("button", { name: /^Where to focus,/ }).click();
    const landscape = page.getByRole("complementary", { name: "Where to focus" });

    // The cards view shows every outcome, unlike the matrix, which shows one
    // at a time.
    await landscape.getByRole("tab", { name: "Cards" }).click();

    // 9.2 + max(9.2 - 3.1, 0) = 15.30 -> 15, which is underserved.
    await expect(landscape.getByText("Underserved · 15")).toBeVisible();
    // 8.0 + max(8.0 - 7.2, 0) = 8.80 -> 9, which is not.
    await expect(landscape.getByText("Served · 9")).toBeVisible();
  });

  test("filters to underserved outcomes only", async ({ page, request }) => {
    await seedOutcomes(request, [UNDERSERVED, SERVED]);
    await openStudio(page);

    await rail(page).getByRole("button", { name: /^Where to focus,/ }).click();
    const landscape = page.getByRole("complementary", { name: "Where to focus" });

    // The table view lists each outcome by statement.
    await landscape.getByRole("tab", { name: "Table" }).click();
    await expect(landscape.getByText(UNDERSERVED.statement)).toBeVisible();
    await expect(landscape.getByText(SERVED.statement)).toBeVisible();

    await landscape.getByLabel("Underserved only (>10)").check();

    await expect(landscape.getByText(UNDERSERVED.statement)).toBeVisible();
    await expect(landscape.getByText(SERVED.statement)).toBeHidden();
  });

  test("switches between the matrix, card, and table views", async ({ page, request }) => {
    await seedOutcomes(request, [UNDERSERVED, SERVED]);
    await openStudio(page);

    await rail(page).getByRole("button", { name: /^Where to focus,/ }).click();
    const landscape = page.getByRole("complementary", { name: "Where to focus" });

    await expect(landscape.getByRole("tab", { name: "Matrix" })).toBeVisible();

    await landscape.getByRole("tab", { name: "Cards" }).click();
    await expect(landscape.getByRole("tab", { name: "Cards" })).toBeVisible();

    await landscape.getByRole("tab", { name: "Table" }).click();
    await expect(landscape.getByRole("columnheader", { name: "Opp. Score" })).toBeVisible();
  });
});
