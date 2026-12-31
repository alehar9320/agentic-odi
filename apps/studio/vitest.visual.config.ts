import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { chromaticPlugin } from "@chromatic-com/vitest/plugin";
import { playwright } from "@vitest/browser-playwright";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const studioPackage = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { version: string };

/**
 * Chromatic's visual tests run in Vitest Browser Mode, so they get their own
 * config: the unit suite in `vite.config.ts` stays on jsdom and never needs a
 * browser.
 *
 * The monthly snapshot bill is protected from three sides. Chromatic bills
 * `tests × builds × browsers × modes` (or viewports), so browser mode only picks
 * up `*.visual.test.tsx` files and every one of them renders in the same single
 * Chromium instance at the same viewport. TurboSnap (`turboSnap` here plus
 * `onlyChanged` in `chromatic.config.json`) then captures only the tests whose
 * Vite module graph changed: unaffected tests are copied at 0.2 billed snapshots
 * each and a build with no affected test is bypassed at 0. Adding a component to
 * visual review stays an explicit, reviewable act: one new file, not a wider
 * glob.
 */
// The CodeHeader PR imports `@assistant-ui/react-markdown` and `lucide-react`
// into the Studio module graph, and `code-header.tsx` imports the `@/hooks/…`
// path alias. Without the alias in this config, vite's dependency scan fails,
// skips pre-bundling entirely, then lazily optimizes deps mid-run ("optimized
// dependencies changed → reloading"), which destabilises the Chromium iframe
// ("iframe did not become ready within 60000ms"). The alias mirrors
// `vite.config.ts`, and `optimizeDeps.include` pre-bundles the heavy deps up
// front so the optimized set stays stable for the whole visual run.
export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src/vendor", import.meta.url)),
    },
  },
  optimizeDeps: {
    include: [
      "@assistant-ui/react",
      "@assistant-ui/react-markdown",
      "@chromatic-com/vitest",
      "@radix-ui/react-toast",
      "idb",
      "lucide-react",
      "mammoth",
      "pdfjs-dist/legacy/build/pdf.mjs",
      "radix-ui",
      "react-markdown",
      "remark-gfm",
      "vitest-browser-react",
    ],
  },
  plugins: [
    react(),
    // The cascade test reads computed styles, so the utilities it measures have
    // to be compiled here exactly as `vite.config.ts` compiles them for the app.
    tailwindcss(),
    chromaticPlugin({
      // Pausing animations at their end frame means shimmer and fade-in
      // components diff on real changes instead of on capture timing.
      pauseAnimationAtEnd: true,
      // Capture only the tests affected by changed files; the rest are copied
      // from the baseline at a lower billing rate. Requires `onlyChanged` in
      // `chromatic.config.json`.
      turboSnap: true,
    }),
  ],
  define: {
    __STUDIO_BUILD_DATE__: JSON.stringify(
      process.env.STUDIO_BUILD_DATE ?? new Date().toISOString().slice(0, 10),
    ),
    __STUDIO_BUILD_COMMIT__: JSON.stringify(
      process.env.STUDIO_BUILD_COMMIT ?? process.env.GITHUB_SHA ?? "dev",
    ),
    __STUDIO_VERSION__: JSON.stringify(studioPackage.version),
  },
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
