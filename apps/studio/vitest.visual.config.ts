import { readFileSync } from "node:fs";

import { chromaticPlugin } from "@chromatic-com/vitest/plugin";
import { playwright } from "@vitest/browser-playwright";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

/**
 * Chromatic's visual tests run in Vitest Browser Mode, so they get their own
 * config: the unit suite in `vite.config.ts` stays on jsdom and never needs a
 * browser.
 *
 * Two deliberate limits keep the monthly snapshot bill small. Chromatic bills
 * `tests × builds × browsers × viewports`, so browser mode only picks up
 * `*.visual.test.tsx` files, and every one of them renders in the same single
 * Chromium instance at the same viewport. Adding a component to visual review
 * is therefore an explicit, reviewable act: one new file, not a wider glob.
 *
 * The build version is defined here too (`vite.config.ts` does the same for the
 * jsdom suite). A visual test mounts real components, several of which read
 * `__STUDIO_VERSION__`, and without the define that is a `ReferenceError` in
 * the browser instead of the version the release manifest carries.
 */
const studioPackage = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version: string };

export default defineConfig({
  define: {
    __STUDIO_BUILD_DATE__: JSON.stringify(new Date().toISOString().slice(0, 10)),
    __STUDIO_VERSION__: JSON.stringify(studioPackage.version),
  },
  plugins: [
    react(),
    chromaticPlugin({
      // Pausing animations at their end frame means shimmer and fade-in
      // components diff on real changes instead of on capture timing.
      pauseAnimationAtEnd: true,
    }),
  ],
  test: {
    include: ["src/**/*.visual.test.tsx"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium", viewport: { width: 900, height: 700 } }],
    },
  },
});
