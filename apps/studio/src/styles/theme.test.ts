import { describe, expect, it } from "vitest";

import themeCss from "./theme.css?raw";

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

/**
 * The body of the `@media (max-width: 390px)` block that carries `selector`.
 *
 * The stylesheet holds more than one phone block — the bar's palette control
 * has its own — so a bare `match` takes whichever comes first. Picking the
 * block by a rule it has to hold keeps a guard pointed at the right one when
 * another 390px block lands above it.
 */
function phoneBlock(selector: string): string {
  const blocks = Array.from(
    themeCss.matchAll(/@media \(max-width: 390px\)\s*\{([\s\S]*?)\n\}/g),
    (match) => match[1],
  );
  const body = blocks.find((block) => block.includes(selector));
  expect(body, `no 390px block carries ${selector}`).toBeDefined();
  return body!;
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

const TEXT_TOKENS = ["text", "muted", "faint", "accent", "green", "amber"];
const SURFACES = ["bg", "bg-raised"];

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
    ]) {
      expect(block, `${selector} keeps its blur`).toContain(selector);
    }
    expect(block).toContain("backdrop-filter: none");
    expect(block).toContain("background-color: var(--bg-raised)");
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

    it(`keeps the focus ring visible at 3:1 in the ${name} theme`, () => {
      const failures = SURFACES.filter((surface) => contrast(tokens.accent, tokens[surface]) < 3);
      expect(failures).toEqual([]);
    });
  }
});

describe("more contrast", () => {
  it("promotes muted and faint past AAA and thickens hairlines", () => {
    const start = themeCss.indexOf("@media (prefers-contrast: more)");
    expect(start, "missing the more-contrast block").toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(start, start + 1400);
    const promoted = {
      dark: { muted: "#c6cad3", faint: "#adb2bf" },
      light: { muted: "#3a4050", faint: "#454c5c" },
    };
    for (const [name, tokens] of [
      ["dark", promoted.dark],
      ["light", promoted.light],
    ] as const) {
      const background = name === "dark" ? dark.bg : light.bg;
      for (const [token, value] of Object.entries(tokens)) {
        expect(block, `${name} --${token} is not promoted`).toContain(`--${token}: ${value}`);
        expect(contrast(value, background), `${name} --${token} on --bg`).toBeGreaterThanOrEqual(7);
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
      /\.composer__shell:has\(\.composer__input:focus-visible\)\s*\{[^}]*outline:\s*2px solid var\(--accent\)/,
    );
    // Only the rectangular inline editor keeps a ring on the textarea itself.
    expect(themeCss).not.toMatch(/^\.composer__input:focus-visible,/m);
    expect(themeCss).toMatch(
      /\.composer--edit \.composer__input:focus-visible\s*\{[^}]*outline-offset:\s*2px/,
    );
  });
});

describe("starter cards", () => {
  it("fills a starter card from the surface token in both themes", () => {
    // A white alpha is invisible over the light page, so the card would read as
    // an outline with no fill (#601). The surface token is defined per theme.
    expect(readBlock(".suggestion {")).toMatch(/background:\s*var\(--surface\)/);
    expect(themeCss).toMatch(
      /\.suggestion:hover:not\(:disabled\)\s*\{[^}]*background:\s*var\(--surface-hover\)/,
    );
  });

  it("gives a phone one full-width starter per line", () => {
    // The row is a grid: one column below 720px, three above it. The 390px block
    // then lets the card fill that column rather than stopping at its 260px cap.
    expect(themeCss).toMatch(/\.composer__starters\s*\{[^}]*grid-template-columns:\s*1fr/);
    expect(themeCss).toMatch(
      /@media \(min-width: 720px\)\s*\{\s*\.composer__starters\s*\{[^}]*grid-template-columns:\s*repeat\(3, 1fr\)/,
    );

    const phone = phoneBlock(".composer__starters .suggestion--card");
    expect(phone).toMatch(/\.composer__starters \.suggestion--card\s*\{[^}]*width:\s*100%/);
    expect(phone).toMatch(/\.composer__starters \.suggestion--card\s*\{[^}]*max-width:\s*none/);
    // The row's class was renamed; a rule naming the old one is silently dead.
    expect(themeCss).not.toContain(".composer__pills");
  });
});

describe("selection and caret", () => {
  it("carries the accent into selection and the caret", () => {
    expect(themeCss).toMatch(
      /::selection\s*\{[^}]*background:\s*color-mix\(in srgb,\s*var\(--accent\)/,
    );
    expect(themeCss).toMatch(/caret-color:\s*var\(--accent\)/);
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
  const FUNCTIONAL_TYPE = [
    ".bar__health {",
    ".composer__hint {",
    ".composer__model-caret {",
    ".composer__model-select {",
    ".attach__meta {",
    ".attach__remove {",
    ".message__time {",
    ".quiet-action {",
  ];

  it("keeps every functional label on the smallest readable step", () => {
    for (const selector of FUNCTIONAL_TYPE) {
      const declared = readBlock(selector).match(/font-size:\s*([^;]+);/)?.[1]?.trim();
      expect(declared, `${selector} has no font-size`).toBeTruthy();
      expect(["var(--text-sm)", "var(--text-base)"], `${selector} is below the floor`).toContain(
        declared,
      );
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
