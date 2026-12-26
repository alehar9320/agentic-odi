import { describe, expect, it } from "vitest";

import themeCss from "./theme.css?raw";

describe("composer semantic border and shadow states", () => {
  it("declares @property --composer-angle and --composer-sheen-x for smooth gradient interpolation", () => {
    expect(themeCss).toContain("@property --composer-angle");
    expect(themeCss).toContain("@property --composer-sheen-x");
  });

  it.each(["thinking", "streaming", "approval", "dictating", "offline"])(
    "defines dark and light theme rules for data-state=%s",
    (state) => {
      expect(themeCss).toContain(`.composer__shell[data-state="${state}"]`);
      expect(themeCss).toContain(`html.theme-light .composer__shell[data-state="${state}"]`);
    },
  );

  it("keeps a visible tinted border on thinking and streaming for browsers without @property or mask-composite", () => {
    const thinkingRule = themeCss.match(
      /\.composer__shell\[data-state="thinking"\]\s*\{([^}]*)\}/,
    )?.[1];
    const streamingRule = themeCss.match(
      /\.composer__shell\[data-state="streaming"\]\s*\{([^}]*)\}/,
    )?.[1];

    expect(thinkingRule).toContain("border-color:");
    expect(thinkingRule).not.toContain("border-color: transparent");
    expect(streamingRule).toContain("border-color:");
    expect(streamingRule).not.toContain("border-color: transparent");
  });

  it("disables composer state animations and pseudo-element shimmer under prefers-reduced-motion", () => {
    const start = themeCss.indexOf("@media (prefers-reduced-motion: reduce)");
    expect(start).toBeGreaterThanOrEqual(0);
    const block = themeCss.slice(start, themeCss.indexOf("html.theme-dark"));
    expect(block).toContain(".composer__shell");
    expect(block).toContain(".composer__shell::before");
    expect(block).toContain("animation: none !important");
    expect(block).toContain("transform: none !important");
  });

  it("does not let idle :focus-within or [data-streaming] overwrite semantic data-state rules", () => {
    expect(themeCss).not.toMatch(/^\.composer__shell:focus-within::before\s*\{/m);
    expect(themeCss).not.toMatch(/^\.composer__shell\[data-streaming="true"\]::before\s*\{/m);
    expect(themeCss).toMatch(
      /^\.composer__shell:where\((?::not\(\[data-state="[^"]+"\]\))+\):focus-within\s*\{/m,
    );
    expect(themeCss).toMatch(
      /^\.composer__shell:where\((?::not\(\[data-state="[^"]+"\]\))+\):focus-within::before\s*\{/m,
    );
    expect(themeCss).toMatch(
      /^\.composer__shell:where\((?::not\(\[data-state="[^"]+"\]\))+\):focus-within::after\s*\{/m,
    );
  });

  it("suppresses active state animations and ::before shimmer while dragging files", () => {
    expect(themeCss).toMatch(
      /\.composer\[data-dragging="true"\] \.composer__shell\s*\{[^}]*animation:\s*none/,
    );
    expect(themeCss).toMatch(
      /\.composer\[data-dragging="true"\] \.composer__shell::before\s*\{[^}]*opacity:\s*0/,
    );
  });
});
