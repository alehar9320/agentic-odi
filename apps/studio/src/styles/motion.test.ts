import { describe, expect, it } from "vitest";

import recordsCss from "./records.css?raw";
import themeCss from "./theme.css?raw";

/**
 * The motion budget, asserted against the stylesheet itself.
 *
 * The house pattern (see `print.test.ts`) reads the CSS as raw text: jsdom has
 * no layout, so the only place a new inline duration can be caught is here.
 * A contributor who adds `transition: 0.33s` to theme.css fails this file
 * rather than shipping a number nobody chose.
 */

/** The `:root` token block, up to its closing brace. */
function tokenBlock(): string {
  const start = themeCss.indexOf(":root {");
  expect(start, "missing :root block").toBeGreaterThanOrEqual(0);
  return themeCss.slice(start, themeCss.indexOf("}", start));
}

/** Everything after the token block, where durations must be tokens. */
function rulesAfterTokens(): string {
  const start = themeCss.indexOf(":root {");
  const end = themeCss.indexOf("}", start);
  return themeCss.slice(end);
}

const DURATION_TOKEN =
  /--motion-(instant|fast|base|slow|loop|ambient-a|ambient-b|aura-focus|aura-stream|dissolve):\s*(\d+ms|0)\s*;/g;
const ALLOWED_LOOPS = [
  "dot-pulse",
  "caret-blink",
  // GPU-composited ambient light-field and composer spectral border; paused
  // outside empty/active states and collapsed to 0ms under reduced motion.
  "aura-drift-a",
  "aura-drift-b",
  "aura-drift-c",
  "aura-spin",
  "composer-orbit",
  "composer-sheen",
  "composer-breath-amber",
  "composer-breath-dictating",
];

describe("motion scale", () => {
  it("defines the duration tokens in :root", () => {
    const names = Array.from(tokenBlock().matchAll(DURATION_TOKEN), (m) => m[1]);
    expect(new Set(names)).toEqual(
      new Set([
        "instant",
        "fast",
        "base",
        "slow",
        "loop",
        "ambient-a",
        "ambient-b",
        "aura-focus",
        "aura-stream",
        "dissolve",
      ]),
    );
  });

  it("keeps the easing helpers in the token block, not a second :root", () => {
    expect(tokenBlock()).toContain("--ease-out:");
    expect(tokenBlock()).toContain("--ease-spring:");
    expect(tokenBlock()).toContain("--ease-in-out:");
    // Exactly one :root block owns the motion values.
    expect(themeCss.match(/^:root \{/gm) ?? []).toHaveLength(1);
  });

  it("uses a token for every duration outside the token block", () => {
    // Token declarations are the only place a raw value may appear; drop them
    // (including the reduced-motion overrides) before scanning for literals.
    const body = rulesAfterTokens().replace(/--[\w-]+:\s*[\d.]+m?s\s*;/g, "");
    const literals = Array.from(
      body.matchAll(/(?<![\w-])(\d+(?:\.\d+)?)(ms|s)\b/g),
      (m) => m[0],
    );
    expect(literals, `raw durations found: ${literals.join(", ")}`).toEqual([]);
  });

  it("declares reduced motion once, at the token layer", () => {
    expect(themeCss.match(/prefers-reduced-motion/g) ?? []).toHaveLength(1);
    const block = themeCss.slice(
      themeCss.indexOf("@media (prefers-reduced-motion: reduce)"),
    );
    for (const name of [
      "fast",
      "base",
      "slow",
      "loop",
      "ambient-a",
      "ambient-b",
      "aura-focus",
      "aura-stream",
      "dissolve",
    ]) {
      expect(block).toContain(`--motion-${name}: 0ms;`);
    }
  });

  it("loops nothing but the allowlisted indicators", () => {
    const loops = Array.from(
      themeCss.matchAll(/animation:\s*([\w-]+)[^;]*infinite/g),
      (m) => m[1],
    );
    expect(new Set(loops)).toEqual(new Set(ALLOWED_LOOPS));
  });

  it("pauses ambient orb animations once the thread leaves the empty state", () => {
    expect(themeCss).toMatch(/\.chat:not\(\.chat--empty\)\s+\.chat__aura-orb\s*\{[^}]*animation-play-state:\s*paused/s);
  });
});

/**
 * The micro-delight set: tactile presses, hover lifts and small celebration
 * pops. Each one is finite and reads the motion tokens, so the reduced-motion
 * collapse above stops them all with no second media query.
 */
describe("micro-delight motion", () => {
  it("gives buttons and chips a tactile press", () => {
    expect(themeCss).toMatch(
      /\.icon-button:active:not\(:disabled\)[^{]*\{[^}]*transform:\s*translateY\(1px\)\s*scale\(0\.97\)/s,
    );
    expect(themeCss).toMatch(/\.rail__chip:active\s*\{[^}]*transform:\s*translateY\(1px\)\s*scale\(0\.96\)/s);
    const hoverRuleIndex = themeCss.lastIndexOf(
      ".rail__chip:hover,\n.rail__chip.is-open {\n  transform: translateY(-1px);",
    );
    expect(hoverRuleIndex).toBeGreaterThan(-1);
    expect(themeCss.lastIndexOf(".rail__chip:active {")).toBeGreaterThan(hoverRuleIndex);
  });

  it("lets the send button launch on hover and squish on press", () => {
    expect(themeCss).toMatch(
      /\.composer__send:hover:not\(:disabled\)\s*\{[^}]*translateY\(-2px\)\s*scale\(1\.05\)/s,
    );
    expect(themeCss).toMatch(
      /\.composer__send:active:not\(:disabled\)\s*\{[^}]*translateY\(0\)\s*scale\(0\.88\)/s,
    );
  });

  it("defines only finite keyframes for the micro-delight pops", () => {
    for (const name of [
      "check-pop",
      "banner-mark-pop",
      "status-dot-breathe",
      "status-dot-pop",
      "rail-count-pop",
      "matrix-node-pop",
      "segmented-pop",
      "odi-react-spark",
      "odi-react-hop",
      "odi-react-settle",
    ]) {
      expect(themeCss, `missing @keyframes ${name}`).toContain(`@keyframes ${name}`);
    }
    for (const name of [
      "score-formula-cross",
      "score-verdict-pop",
      "score-saved-pop",
    ]) {
      expect(recordsCss, `missing @keyframes ${name}`).toContain(`@keyframes ${name}`);
    }
    // No micro-delight animation may loop: only the allowlisted indicators do.
    expect(themeCss).not.toMatch(/\.status-dot\.is-busy\s*\{[^}]*infinite/s);
    expect(themeCss).toMatch(/\.status-dot\.is-busy\s*\{[^}]*var\(--motion-loop\)[^;]*\s2;/s);
  });

  it("pops the opportunity point and the chosen segment with the spring easing", () => {
    expect(themeCss).toMatch(
      /\.matrix-node--selected\s*\{[^}]*scale\(1\.08\)[^}]*matrix-node-pop/s,
    );
    expect(themeCss).toMatch(
      /\.matrix-node:hover,\s*\n\.matrix-node:focus-visible\s*\{[^}]*scale\(1\.12\)/s,
    );
    expect(themeCss).toMatch(
      /\.profile-segmented__btn\[aria-pressed="true"\]\s*\{[^}]*segmented-pop/s,
    );
  });

  it("gives changed rail counts and copied actions their own one-shot pop", () => {
    expect(themeCss).toMatch(/\.rail__count\s*\{[^}]*animation:\s*rail-count-pop/s);
    expect(themeCss).toMatch(
      /\.quiet-action\[data-copied="true"\]\s+svg\s*\{[^}]*animation:\s*check-pop/s,
    );
  });

  it("flashes saved scores green only during score-saved-pop and returns to muted", () => {
    expect(recordsCss).not.toMatch(/\.score-popover__stored\s+b\.is-fresh\s*\{[^}]*color\s*:/s);
    const start = recordsCss.indexOf("@keyframes score-saved-pop");
    expect(start).toBeGreaterThanOrEqual(0);
    const keyframeBlock = recordsCss.slice(start);
    expect(keyframeBlock).toMatch(/0%\s*\{[^}]*color:\s*var\(--success\)/);
    expect(keyframeBlock).toMatch(/100%\s*\{[^}]*color:\s*var\(--muted-foreground\)/);
  });
});
