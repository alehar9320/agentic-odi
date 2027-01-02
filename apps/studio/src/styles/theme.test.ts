import { describe, expect, it } from "vitest";

import { BREAKPOINTS, SHELL_MOBILE_QUERY } from "../lib/breakpoints";
import themeCss from "./theme.css?raw";
import mainstageCss from "./mainstage.css?raw";
import guidedTourCss from "../onboarding/guidedTour/guidedTour.css?raw";

/**
 * Colour and token guards for the theme.
 *
 * Contrast is measured here from the token values themselves rather than in
 * jsdom, which has no layout to resolve `var()` chains against. Any surface
 * regression that breaks a token shows up as a failing ratio instead of as
 * unreadable text in a screenshot nobody looked at.
 */

function readBlock(selector: string): string {
  const start = themeCss.indexOf(selector);
  expect(start, `missing ${selector} block`).toBeGreaterThanOrEqual(0);
  const open = themeCss.indexOf("{", start);
  return themeCss.slice(open + 1, themeCss.indexOf("}", open));
}

function readBlockIn(css: string, selector: string): string {
  const start = css.indexOf(selector);
  expect(start, `missing ${selector} block`).toBeGreaterThanOrEqual(0);
  const open = css.indexOf("{", start);
  return css.slice(open + 1, css.indexOf("}", open));
}

function colorTokens(body: string): Record<string, string> {
  return Object.fromEntries(
    Array.from(body.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-fA-F]{6})\s*;/g), (match) => [
      match[1],
      match[2],
    ]),
  );
}

const dark = colorTokens(readBlock(":root {"));
const light = { ...dark, ...colorTokens(readBlock("html.theme-light")) };

function channels(hex: string): number[] {
  return Array.from(hex.replace("#", "").matchAll(/../g), (pair) => {
    const value = parseInt(pair[0], 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(foreground: string, background: string): number {
  const [lighter, darker] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (lighter + 0.05) / (darker + 0.05);
}

const TEXT_TOKENS = [
  "foreground",
  "muted-foreground",
  "primary",
  "destructive",
  "success",
  "warning",
];
const SURFACES = ["background", "card", "popover", "muted", "accent", "secondary"];
const BOUNDARY_SURFACES = ["background", "card", "popover", "muted"];

describe("reduced transparency", () => {
  it("drops every blur and goes opaque", () => {
    const start = themeCss.indexOf("@media (prefers-reduced-transparency: reduce)");
    expect(start, "missing the reduced-transparency block").toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(start, start + 1400);
    for (const selector of [
      ".scrim",
      ".bar",
      ".outcome-card",
      ".settings-drawer",
      ".banner",
      ".changelog-modal",
      ".changelog-overlay",
      ".diagnostics-overlay",
      ".suggestion-modal",
      ".catchup-summary",
      ".studio-metric",
      ".composer__shell",
    ]) {
      expect(block, `${selector} keeps its blur`).toContain(selector);
    }
    expect(block).toContain("backdrop-filter: none");
    expect(block).toContain("background-color: var(--card)");
  });
});

describe("theme contrast", () => {
  for (const [name, tokens] of [
    ["dark", dark],
    ["light", light],
  ] as const) {
    it(`keeps every text token at WCAG AA (4.5:1) in the ${name} theme`, () => {
      const failures = TEXT_TOKENS.flatMap((token) =>
        SURFACES.filter((surface) => contrast(tokens[token], tokens[surface]) < 4.5).map(
          (surface) =>
            `--${token} ${tokens[token]} on --${surface} ${tokens[surface]}: ${contrast(
              tokens[token],
              tokens[surface],
            ).toFixed(2)}:1`,
        ),
      );
      expect(failures).toEqual([]);
    });

    it(`keeps filled-control ink pairs at WCAG AA (4.5:1) in the ${name} theme`, () => {
      const pairs: [string, string][] = [
        ["primary-foreground", "primary"],
        ["primary-foreground", "primary-strong"],
        ["destructive-foreground", "destructive"],
        ["background", "foreground"],
      ];
      const failures = pairs
        .filter(([fg, bg]) => contrast(tokens[fg], tokens[bg]) < 4.5)
        .map(
          ([fg, bg]) =>
            `--${fg} ${tokens[fg]} on --${bg} ${tokens[bg]}: ${contrast(
              tokens[fg],
              tokens[bg],
            ).toFixed(2)}:1`,
        );
      expect(failures).toEqual([]);
    });

    it(`keeps the focus ring and input borders visible at 3:1 in the ${name} theme`, () => {
      const failures = ["ring", "input"].flatMap((token) =>
        BOUNDARY_SURFACES.filter((surface) => contrast(tokens[token], tokens[surface]) < 3).map(
          (surface) =>
            `--${token} ${tokens[token]} on --${surface} ${tokens[surface]}: ${contrast(
              tokens[token],
              tokens[surface],
            ).toFixed(2)}:1`,
        ),
      );
      expect(failures).toEqual([]);
    });
  }
});

describe("assistant reply text", () => {
  it("follows the active text token instead of a fixed dark-theme colour", () => {
    const block = readBlock(".message__body {");
    expect(block).not.toMatch(/#[0-9a-fA-F]{6}/);
    expect(block).toMatch(/color:\s*var\(--foreground\)/);
  });
});

describe("more contrast", () => {
  it("promotes muted-foreground past AAA and thickens hairlines", () => {
    const start = themeCss.indexOf("@media (prefers-contrast: more)");
    expect(start, "missing the more-contrast block").toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(start, start + 1400);
    const promoted = {
      dark: { "muted-foreground": "#c6cad3" },
      light: { "muted-foreground": "#3a4050" },
    };
    for (const [name, tokens] of [
      ["dark", promoted.dark],
      ["light", promoted.light],
    ] as const) {
      const background = name === "dark" ? dark.background : light.background;
      for (const [token, value] of Object.entries(tokens)) {
        expect(block, `${name} --${token} is not promoted`).toContain(`--${token}: ${value}`);
        expect(contrast(value, background), `${name} --${token} on --background`).toBeGreaterThanOrEqual(7);
      }
    }
    expect(block).toContain("border-width: 1.5px");
  });
});

describe("theme tokens", () => {
  it("defines every custom property the stylesheet references without a fallback", () => {
    const referenced = new Set(
      Array.from(themeCss.matchAll(/var\(--([a-z0-9-]+)\s*\)/g), (match) => match[1]),
    );
    const missing = Array.from(referenced).filter(
      (name) => !new RegExp(`--${name}:`).test(themeCss),
    );
    expect(missing).toEqual([]);
  });
});

describe("theme change", () => {
  it("cross-fades only through the fading class", () => {
    expect(themeCss).toMatch(
      /html\.theme-fading[^{]*\{[^}]*transition-duration:\s*var\(--motion-fast\)/,
    );
  });
});

describe("composer focus ring", () => {
  it("follows the capsule's shape instead of floating inside it", () => {
    expect(themeCss).toMatch(
      /\.composer__shell:has\(\.composer__input:focus-visible\)\s*\{[^}]*outline:\s*2px solid var\(--primary\)/,
    );
    // Only the rectangular inline editor keeps a ring on the textarea itself.
    expect(themeCss).not.toMatch(/^\.composer__input:focus-visible,/m);
    expect(themeCss).toMatch(
      /\.composer--edit \.composer__input:focus-visible\s*\{[^}]*outline-offset:\s*2px/,
    );
  });
});

describe("selection and caret", () => {
  it("carries the accent into selection and the caret", () => {
    expect(themeCss).toMatch(
      /::selection\s*\{[^}]*background:\s*color-mix\(in srgb,\s*var\(--primary\)/,
    );
    expect(themeCss).toMatch(/caret-color:\s*var\(--primary\)/);
  });
});

describe("assistant-ui / shadcn Tailwind bridge", () => {
  it("maps every semantic color token used in src/vendor/ in @theme inline and theme.css", () => {
    const required = [
      "background",
      "foreground",
      "card",
      "card-foreground",
      "popover",
      "popover-foreground",
      "primary",
      "primary-foreground",
      "secondary",
      "secondary-foreground",
      "muted",
      "muted-foreground",
      "accent",
      "accent-foreground",
      "destructive",
      "destructive-foreground",
      "input",
      "ring",
    ];
    for (const token of required) {
      expect(dark[token], `dark :root missing --${token}`).toBeTruthy();
      expect(light[token], `light html.theme-light missing --${token}`).toBeTruthy();
    }
    const darkBlock = readBlock(":root {");
    const lightBlock = readBlock("html.theme-light");
    for (const token of ["border", "border-strong"]) {
      expect(darkBlock, `dark :root missing --${token}`).toMatch(new RegExp(`--${token}:`));
      expect(lightBlock, `light html.theme-light missing --${token}`).toMatch(
        new RegExp(`--${token}:`),
      );
    }
  });
});

describe("touch reveal and target size", () => {
  it("declares the touch reveal after the rules that hide the actions", () => {
    const hideAt = themeCss.indexOf(".message__actions--user {");
    expect(hideAt, "missing .message__actions--user").toBeGreaterThanOrEqual(0);

    const touchBlocks = Array.from(
      themeCss.matchAll(/@media \(hover: none\) \{[\s\S]*?\n\}/g),
    ).filter((block) => block[0].includes(".message__actions"));

    expect(touchBlocks.length, "no touch reveal for the message actions").toBeGreaterThan(0);
    for (const block of touchBlocks) {
      expect(block.index ?? -1, "the touch reveal is declared before the rule it overrides")
        .toBeGreaterThan(hideAt);
      expect(block[0], "the touch reveal misses the user row").toContain(".message__actions--user");
    }
  });

  it("gives every small control a 24px minimum target", () => {
    for (const selector of [".attach__remove {", ".branch-picker__step {"]) {
      expect(readBlock(selector), `${selector} is under 24px wide`).toMatch(/min-width:\s*24px/);
      expect(readBlock(selector), `${selector} is under 24px tall`).toMatch(/min-height:\s*24px/);
    }
    for (const selector of [".composer__model-select {", ".quiet-action {"]) {
      expect(readBlock(selector), `${selector} is under 24px tall`).toMatch(/min-height:\s*24px/);
    }
  });
});

describe("functional type floor", () => {
  const FLOOR_VALUES = ["var(--text-sm)", "var(--text-base)"];

  const FUNCTIONAL_TYPE = [
    { css: themeCss, selector: ".bar__health {" },
    { css: themeCss, selector: ".composer__hint {" },
    { css: themeCss, selector: ".composer__model-caret {" },
    { css: themeCss, selector: ".attach__meta {" },
    { css: themeCss, selector: ".attach__remove {" },
    { css: themeCss, selector: ".message__time {" },
    { css: themeCss, selector: ".quiet-action {" },
    { css: themeCss, selector: ".model-picker__value {" },
    { css: themeCss, selector: ".model-picker__manage {" },
    { css: themeCss, selector: ".palette__description {" },
    { css: themeCss, selector: ".message__tag {" },
    { css: themeCss, selector: "button.message__tag {" },
    { css: themeCss, selector: ".pill-works {" },
    { css: themeCss, selector: ".capability-popover__subtitle {" },
    { css: themeCss, selector: ".capability-popover__empty {" },
    { css: themeCss, selector: ".capability-popover__label {" },
    { css: themeCss, selector: ".capability-popover__description {" },
    { css: themeCss, selector: ".capability-popover__state {" },
    { css: themeCss, selector: ".capability-popover__reason {" },
    { css: themeCss, selector: ".capability-popover__action {" },
    { css: mainstageCss, selector: ".message__byline {" },
    {
      css: guidedTourCss,
      selector: ".studio-tour-popover .driver-popover-prev-btn,",
    },
    { css: guidedTourCss, selector: ".studio-tour-popover .driver-popover-next-btn {" },
  ];

  it("keeps every functional label on the smallest readable step", () => {
    for (const { css, selector } of FUNCTIONAL_TYPE) {
      const declared = readBlockIn(css, selector)
        .match(/font-size:\s*([^;]+);/)?.[1]?.trim();
      expect(declared, `${selector} has no font-size`).toBeTruthy();
      expect(
        FLOOR_VALUES,
        `${selector} is below the floor`,
      ).toContain(declared);
    }
  });

  const CSS_ONLY_CLASSES = new Set([
    "driver-popover-prev-btn",
    "driver-popover-next-btn",
    "composer__model-caret",
    "attach__meta",
    "attach__remove",
  ]);

  it("guards only selectors that exist in non-test source", () => {
    const tsxSources = Object.fromEntries(
      Object.entries(
        import.meta.glob("../**/*.{ts,tsx}", {
          query: "?raw",
          import: "default",
          eager: true,
        }),
      ).filter(([key]) => !key.includes(".test.") && !key.includes(".d.ts")),
    );
    const source = Object.values(tsxSources).join("\n");

    for (const { selector } of FUNCTIONAL_TYPE) {
      const classTokens = Array.from(
        selector.matchAll(/\.([a-z0-9_-]+)/g),
        (match) => match[1],
      );
      const lastClass = classTokens[classTokens.length - 1];
      const exempt =
        CSS_ONLY_CLASSES.has(lastClass) || lastClass === "studio-tour-popover";
      expect(
        source.includes(lastClass) || exempt,
        `${selector}: class "${lastClass}" has no non-test TS/TSX use`,
      ).toBeTruthy();
    }
  });
});

/**
 * The banner docks are Radix toast viewports, which render an `<ol>`. Preflight
 * is deliberately off (#385), so the user agent's list margins (1em top and
 * bottom), indent and markers survive unless the dock resets them. jsdom applies
 * no user-agent styles, so a class-only test cannot see the gap; the stylesheet
 * is the contract. `e2e/shell-layout.spec.ts` measures the result in a browser.
 */
describe("banner docks", () => {
  it("reset the list box the Radix viewport renders", () => {
    const dock = readBlock(".banner-dock {");
    expect(dock).toMatch(/(^|;|\s)margin:\s*0;/);
    expect(dock).toMatch(/(^|;|\s)padding:\s*0;/);
    expect(dock).toMatch(/list-style:\s*none;/);
  });

  it("gives the bar its breathing space where the bar actually lives", () => {
    // The bar sits inside `.shell > .shell__center`, never directly under
    // `.studio-app`, so a `.studio-app > .bar` selector matches nothing.
    expect(themeCss).toMatch(
      /\.studio-app:not\(:has\(\.banner-dock--top:not\(\.banner-dock--empty\)\)\)\s+\.shell__center\s*>\s*\.bar\s*\{\s*margin-top:\s*4px;/,
    );
  });
});

describe("mobile first-impression layout", () => {
  const mobileBlockStart = themeCss.indexOf("/* Mobile first-impression layout */");

  it("removes double horizontal padding and nested scroll on the empty welcome stage at <=640px", () => {
    expect(
      mobileBlockStart,
      "missing /* Mobile first-impression layout */ section",
    ).toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(mobileBlockStart, mobileBlockStart + 2800);
    expect(block).toContain("@media (max-width: 640px)");
    expect(block).toContain(".chat--empty .chat__scroll");
    expect(block).toContain("padding: 0 var(--space-4)");
    expect(block).toContain(".chat--empty .chat__welcome");
    expect(block).toContain("overflow-y: visible");
    expect(block).toContain("padding: var(--space-3) 0 calc(20px + env(safe-area-inset-bottom, 0px))");
  });

  it("tightens hero vertical reservation on mobile so the composer sits comfortably above the fold", () => {
    expect(mobileBlockStart).toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(mobileBlockStart, mobileBlockStart + 2800);
    expect(block).toContain(".hero__line");
    expect(block).toContain("min-height: 0");
  });

  it("uses a two-row composer card with a non-collapsing input on mobile", () => {
    expect(mobileBlockStart).toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(mobileBlockStart, mobileBlockStart + 3600);
    expect(block).toContain(".composer__shell");
    expect(block).toContain("flex-direction: column");
    expect(block).toContain("align-items: stretch");
    expect(block).toContain(".composer__input");
    expect(block).toContain("min-height: 48px");
    expect(block).toContain(".composer__actions");
    expect(block).toContain("justify-content: flex-end");
  });

  it("compacts the mobile hero and returning-session card", () => {
    expect(mobileBlockStart).toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(mobileBlockStart, mobileBlockStart + 7000);
    expect(readBlockIn(block, ".hero__line {")).toContain("max-width: 26ch");
    expect(readBlockIn(block, ".chat__welcome-inner {")).toContain("gap: 16px");
    expect(readBlockIn(block, ".resume-card {")).toContain("flex-wrap: nowrap");
    expect(readBlockIn(block, ".resume-card__action {")).toContain("min-height: 44px");
    expect(readBlockIn(block, ".resume-card__dismiss {")).toContain("min-width: 44px");
  });

  it("stacks starter suggestions as full-width cards on mobile", () => {
    expect(mobileBlockStart).toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(mobileBlockStart, mobileBlockStart + 6000);
    expect(readBlockIn(block, ".composer__starters {")).toContain(
      "flex-direction: column",
    );
    expect(readBlockIn(block, ".composer__starters {")).toContain("overflow: visible");
    expect(readBlockIn(block, ".suggestion--card {")).toContain("min-height: 44px");
    expect(readBlockIn(block, ".suggestion--card {")).toContain("white-space: normal");
    expect(
      readBlockIn(block, ".suggestion--card .suggestion__description {"),
    ).toContain("display: block");
    expect(readBlockIn(block, ".composer__send {")).toContain("width: 48px");
    expect(readBlockIn(block, ".bar--minimal .icon-button {")).toContain("width: 44px");
    expect(readBlockIn(block, ".views-menu__trigger {")).toContain("height: 44px");
    expect(readBlockIn(block, ".quiet-action {")).toContain("min-height: 44px");
    expect(readBlockIn(block, ".composer__starter--link {")).toContain(
      "min-height: 44px",
    );
  });

  it("repeats the composer toolbar targets after the later base rules", () => {
    const matches = Array.from(themeCss.matchAll(/@media \(max-width: 640px\) \{/g));
    expect(matches.length).toBeGreaterThan(0);
    const finalBlock = themeCss.slice(matches[matches.length - 1].index ?? 0);
    expect(finalBlock).toContain(".composer__attach");
    expect(finalBlock).toContain("width: 44px");
    expect(readBlockIn(finalBlock, ".composer__send {")).toContain("width: 48px");
    expect(readBlockIn(finalBlock, ".views-menu__trigger {")).toContain("height: 44px");
    expect(readBlockIn(finalBlock, ".local-ai-pill {")).toContain("min-height: 44px");
    expect(readBlockIn(finalBlock, ".skip-link {")).toContain("min-height: 44px");
    expect(readBlockIn(finalBlock, ".composer__starters {")).toContain("mask-image: none");
  });

  it("does not force suggestion--pill to full width inside @media (max-width: 390px)", () => {
    const start390 = themeCss.indexOf("@media (max-width: 390px) {\n  /* Mobile palette sheet");
    const legacyBlock = themeCss.match(/@media \(max-width: 390px\) \{[\s\S]*?\.suggestion\s*\{[^}]*width:\s*100%/);
    expect(legacyBlock).toBeNull();
    expect(start390).toBeGreaterThanOrEqual(0);
  });

  it("keeps ShellBar touch-friendly on narrow phones", () => {
    expect(mobileBlockStart).toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(mobileBlockStart, mobileBlockStart + 5200);
    expect(block).toContain(".bar--minimal");
    expect(block).toContain("env(safe-area-inset-top, 0px)");
  });
});

describe("the mobile breakpoint contract (#578)", () => {
  it("names the three widths in the stylesheet header", () => {
    expect(themeCss).toContain("--shell-mobile: 1023px");
    expect(themeCss).toContain("--compact: 640px");
    expect(themeCss).toContain("--small-phone: 390px");
    expect(themeCss).toContain(`--shell-mobile: ${BREAKPOINTS.shellMobile}px`);
    expect(themeCss).toContain(`--compact: ${BREAKPOINTS.compact}px`);
    expect(themeCss).toContain(`--small-phone: ${BREAKPOINTS.smallPhone}px`);
  });

  it("keeps the shell query and the stylesheet widths in sync", () => {
    expect(SHELL_MOBILE_QUERY).toBe(`(max-width: ${BREAKPOINTS.shellMobile}px)`);
    expect(themeCss).toContain(`(max-width: ${BREAKPOINTS.compact}px)`);
    expect(themeCss).toContain(`(max-width: ${BREAKPOINTS.smallPhone}px)`);
  });

  it("turns the shell into a column and styles the bottom bar", () => {
    expect(themeCss).toContain(".shell--mobile {");
    expect(themeCss).toContain(".mobile-bottom-nav {");
    expect(themeCss).toContain(".mobile-bottom-nav__item {");
    expect(themeCss).toContain("min-height: 44px");
  });

  it("resets right: auto on the rail stop-and-start confirmation so it sizes to its content", () => {
    const railAskBlock = readBlock(".drawer__rail-item .bar__new-ask");
    expect(railAskBlock).toContain("left: 100%;");
    expect(railAskBlock).toContain("right: auto;");
  });
});

describe("component surface and focus invariants", () => {
  it("gives the quote toolbar a visible focus ring and distinct hover surface", () => {
    const toolbar = readBlock(".quote-toolbar {");
    const hover = readBlock(".quote-toolbar__action:hover {");
    const focus = readBlock(".quote-toolbar__action:focus-visible {");
    expect(toolbar).toContain("background: var(--popover)");
    expect(hover).toContain("background: var(--accent)");
    expect(focus).toMatch(/outline:\s*2px solid var\(--primary\)/);
  });

  it("keeps ui-stat and ui-card__evidence on the neutral --muted well", () => {
    expect(readBlock(".ui-stat {")).toContain("background: var(--muted)");
    expect(readBlock(".ui-card__evidence {")).toContain("background: var(--muted)");
  });

  it("gives the unknown status dot a contrasting ink token visible in light mode", () => {
    expect(readBlock(".status-dot.is-unknown {")).toContain("background: var(--muted-foreground)");
  });

  it("lays out lens__head as a two-column grid with a dedicated sibling nav row and transparent view pills", () => {
    const head = readBlock("\n.lens__head {");
    const views = readBlock(".lens__views {");
    const view = readBlock(".lens__view {");
    expect(head).toContain("display: grid");
    expect(views).toContain("grid-row: 3");
    expect(views).toContain("grid-column: 1 / -1");
    expect(view).toContain("background: transparent");
    expect(view).toContain("color: var(--muted-foreground)");
  });

  it("uses the foreground --primary token for a submitted rating label", () => {
    expect(readBlock('.quiet-action[data-submitted="true"] {')).toContain("color: var(--primary)");
  });
});

describe("settings and customize mobile layout (#1803)", () => {
  const marker = "/* Settings, Customize, and provider-key rows on narrow screens (#1803).";
  const mobileStart = themeCss.indexOf(marker);

  it("wraps the customize tabs and compacts the page padding on phones", () => {
    expect(mobileStart).toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(mobileStart);
    expect(block).toContain("@media (max-width: 640px)");

    const customize = readBlockIn(block, ".customize {");
    expect(customize).toContain("padding: 14px 16px 28px;");

    const types = readBlockIn(block, ".customize__types {");
    expect(types).toContain("flex-wrap: wrap;");
    expect(types).toContain("gap: 8px;");
  });

  it("gives the settings index and connection rows touch targets and wrapping", () => {
    expect(mobileStart).toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(mobileStart);
    expect(block).toContain("@media (max-width: 1023px), (pointer: coarse)");

    const index = readBlockIn(block, ".settings__index-link {");
    expect(index).toContain("min-height: 44px;");
    expect(index).toContain("padding: 8px 12px;");

    const list = readBlockIn(block, ".connection-list li {");
    expect(list).toContain("flex-wrap: wrap;");
    expect(list).toContain("gap: 8px;");
  });

  it("breaks long storage paths and connection values instead of overflowing", () => {
    expect(readBlock(".settings__storage-summary {")).toContain("overflow-wrap: anywhere;");
    expect(readBlock(".connection-list__value {")).toContain("overflow-wrap: anywhere;");
  });
});
