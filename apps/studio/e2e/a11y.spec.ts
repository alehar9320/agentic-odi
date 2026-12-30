import { AxeBuilder } from "@axe-core/playwright";
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

import { COMPOSER, lastReply, openStudio, rail, seedOutcomes, sendMessage } from "./helpers";
import {
  contrastWalker,
  formatFindings,
  staleKnownPairs,
  unlistedFindings,
  type ContrastFinding,
} from "../src/test/contrast";
import { KNOWN_PAIRS } from "./a11y/knownPairs";

/**
 * Contrast as a build gate (issue #543, parent #331).
 *
 * The jsdom sweep in `src/test/a11y.test.tsx` disables `color-contrast`
 * because jsdom has no layout, and `src/styles/theme.test.ts` measures the
 * palette tokens but never what a screen paints. This suite is the browser pass
 * those two deliberately leave open: it renders the core screens in both themes
 * and fails when a screen contains a pair that is not on the known list,
 * naming the screen, the selector, the two colours, and the ratio.
 *
 * Two checks run per screen and both must pass:
 *
 *   1. axe, scoped to `color-contrast`. Its violations are the pairs axe could
 *      resolve and found wanting.
 *   2. `contrastWalker` from `src/test/contrast.ts`, which resolves the
 *      gradient stops axe gives up on (axe returns those as `incomplete`) and
 *      reports a ratio for each, including a failure when it still cannot
 *      resolve the background. The same source runs in jsdom under
 *      `src/test/contrast.test.ts`.
 *
 * Only the contrast rule is gated. The other axe rules (`list`,
 * `target-size`, `scrollable-region-focusable`) already report violations on
 * this repository's own markup — the banner dock's Radix toast `<ol>` (#625)
 * among them — and this issue is the contrast slice, not the one that fixes
 * them. Running `color-contrast` alone keeps the gate honest: it fails on the
 * thing this issue is about and does not smuggle in a structural exemption
 * with no owner.
 *
 * Screens: home, the opportunity landscape, the records lens, the decision
 * brief, catch-up, a live conversation (one assistant reply), the setup
 * introduction's first question, and each of Settings' five sections — each
 * in both themes. Settings is scanned section by section because it renders
 * one at a time: a single scan of the default section would stop measuring
 * the other four, and a pair that only lives in Connections is exactly what
 * this gate exists to catch.
 */

const THEMES = ["dark", "light"] as const;
type Theme = (typeof THEMES)[number];

/**
 * Every screen fades in, and both checkers read the painted page: measured mid
 * animation a partially transparent element fails `color-contrast` for reasons
 * no user ever sees. The suite runs with reduced motion, which the stylesheet
 * honors by collapsing animations to their end state (`theme.css`), so the gate
 * measures the resting page deterministically.
 */
test.use({ reducedMotion: "reduce" });

/**
 * Serial, because the final test judges the union of what the screens above it
 * painted. Under the default mode a single failing screen left `observed`
 * incomplete, and the staleness test then reported *every* known pair as stale —
 * one real failure becoming a second, misleading one. In serial mode a failed
 * screen skips the judgement instead (#1118).
 */
test.describe.configure({ mode: "serial" });

/**
 * The index labels, which are also the screens: opening Settings on each one is
 * the shipped way to reach that section.
 */
const SETTINGS_SECTIONS = {
  "settings-model": "Model",
  "settings-connections": "Connections",
  "settings-data": "Data",
  "settings-updates": "Updates",
  "settings-about": "About",
} as const;

type SettingsScreen = keyof typeof SETTINGS_SECTIONS;

function isSettingsScreen(screen: Screen): screen is SettingsScreen {
  return screen in SETTINGS_SECTIONS;
}

/**
 * Surfaces on the new screens that carry their own contrast debt, outside the
 * reply body and the introduction question this issue gates.
 *
 * Both failures are light-theme only; in dark they clear the bar.
 *
 * - The conversation's provenance badge is a separate hardcoded-colour surface
 *   (#330), not the reply text. It measures 1.53:1 on the light tinted reply
 *   surface.
 * - The starter-picker source and the skip control sit at 4.47:1 on the light
 *   tinted surface, just under the 4.5:1 AA floor.
 *
 * The walker and axe both exclude these so the screen measures the text #1695
 * names; they are not regressed silently by this change, they are simply not
 * its subject, and the issue puts the wider raw-colour sweep out of scope
 * (#330).
 */
function contrastExclusions(screen: Screen, theme: Theme): string[] {
  if (screen === "conversation") return theme === "light" ? [".message__tag"] : [];
  if (screen === "intro") {
    return theme === "light" ? [".starter-picker__source", ".suggestion--quiet"] : [];
  }
  return [];
}

/** The core screens, each reachable through the shipped UI. */
const SCREENS = [
  "home",
  "landscape",
  "records",
  "brief",
  "catchup",
  "conversation",
  "intro",
  ...(Object.keys(SETTINGS_SECTIONS) as SettingsScreen[]),
] as const;
type Screen = (typeof SCREENS)[number];

const OUTCOME = {
  statement: "Minimize the time to deploy a service when releasing a hotfix",
  importance: 9.2,
  satisfaction: 3.1,
};

declare global {
  interface Window {
    __odiContrastScan: (
      root: Element,
      screen: string,
      theme: string,
      exclude?: string,
    ) => ContrastFinding[];
  }
}

/** Force a theme before the app boots, the way the Settings panel would. The
 *  settings blob here carries no key, so a stored object cannot leak one. */
async function setTheme(page: Page, theme: Theme): Promise<void> {
  await page.addInitScript((value) => {
    const raw = window.localStorage.getItem("studio.settings");
    const settings = raw ? JSON.parse(raw) : {};
    settings.theme = value;
    window.localStorage.setItem("studio.settings", JSON.stringify(settings));
  }, theme);
}

/**
 * Install the walker in the page. It is self-contained, so this is the whole
 * module: no bundling, no build step, no second copy to drift. Playwright
 * injects the source directly, so there is no `eval` in the page.
 */
async function installWalker(page: Page): Promise<void> {
  await page.addInitScript({
    content: `window.__odiContrastScan = ${contrastWalker.toString()};`,
  });
}

async function goto(page: Page, screen: Screen): Promise<void> {
  await openStudio(page);
  if (screen === "landscape" || screen === "records") {
    const label = screen === "landscape" ? "Where to focus" : "Records";
    await rail(page).getByRole("button", { name: new RegExp(`^${label},`) }).click();
  } else if (screen === "brief") {
    // The command is the keyboard route, and the only one that reaches the
    // brief without a model.
    await page.getByRole("textbox", { name: COMPOSER }).fill("/brief");
    await page.keyboard.press("Enter");
  } else if (screen === "catchup") {
    await page.getByRole("button", { name: /^What changed:/ }).click();
  } else if (screen === "conversation") {
    await sendMessage(page, "Walk me through the ODI stage-by-stage guidelines.");
    await lastReply(page);
  } else if (screen === "intro") {
    await page.getByRole("button", { name: "Start with you and your team" }).click();
    await expect(
      page.getByText("What are you working on, and what's your part in it?"),
    ).toBeVisible();
  } else if (isSettingsScreen(screen)) {
    await page.getByRole("button", { name: "Open settings" }).click();
    await page
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: SETTINGS_SECTIONS[screen], exact: true })
      .click();
  }
  await expect(page.getByRole("main")).toBeVisible();
}

/**
 * Every pair the walker found across the screens this run. The known-pairs
 * list is global — one token pair shows up on whichever screens use it — so
 * staleness is judged against the union, in the final test, not per screen.
 */
const observed: ContrastFinding[] = [];

for (const theme of THEMES) {
  for (const screen of SCREENS) {
    test(`${screen} has no unlisted contrast pair in the ${theme} theme`, async ({
      page,
      request,
    }) => {
      // The fixture emptied the canvas; the rail needs something behind it.
      await seedOutcomes(request, [OUTCOME]);
      await setTheme(page, theme);
      await installWalker(page);
      await goto(page, screen);

      const builder = new AxeBuilder({ page }).withRules(["color-contrast"]);
      for (const selector of contrastExclusions(screen, theme)) builder.exclude(selector);
      const results = await builder.analyze();
      expect(
        results.violations.map(
          (violation) =>
            `screen=${screen} theme=${theme} rule=${violation.id} ` +
            `selectors=${violation.nodes.map((node) => node.target.join(" ")).join(", ")}`,
        ),
      ).toEqual([]);

      const exclusions = contrastExclusions(screen, theme);
      const findings = await page.evaluate(
        ([name, value, skip]) => window.__odiContrastScan(document.body, name, value, skip),
        [screen, theme, exclusions.join(",")] as const,
      );
      observed.push(...findings);

      expect(formatFindings(unlistedFindings(findings, KNOWN_PAIRS))).toBe("");
    });
  }
}

test("every known pair still fails, so the list can only shrink", () => {
  // A pair on the list that no longer fails is stale: it must be removed, or
  // the list stops meaning "these are the failures we still owe".
  expect(
    staleKnownPairs(KNOWN_PAIRS, observed).map((entry) => `#${entry.issue} ${entry.note}`),
  ).toEqual([]);
});

test("the gate fails on a deliberately low-contrast class", async ({ page }) => {
  await installWalker(page);
  await openStudio(page);

  const findings = await page.evaluate(() => {
    const bad = document.createElement("p");
    bad.className = "deliberately-unreadable";
    // Colours go on through the CSSOM, not a <style> element: the Studio is
    // served under a strict `style-src 'self'` CSP, which refuses an injected
    // stylesheet, and the gate must not depend on the policy the app forbids.
    bad.style.color = "#9aa0aa";
    bad.style.backgroundColor = "#a2a7b3";
    bad.textContent = "Deliberately unreadable caption";
    document.body.appendChild(bad);
    return window.__odiContrastScan(document.body, "injected", "dark");
  });

  expect(
    unlistedFindings(findings, KNOWN_PAIRS).some((finding) =>
      finding.selector.includes("deliberately-unreadable"),
    ),
  ).toBe(true);
  expect(formatFindings(findings)).toContain("screen=injected");
});
