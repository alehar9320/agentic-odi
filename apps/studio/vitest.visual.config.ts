import { fileURLToPath } from "node:url";

import { chromaticPlugin } from "@chromatic-com/vitest/plugin";
import { playwright } from "@vitest/browser-playwright";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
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
  // The `@` mapping from vite.config.ts: `@/` is the vendored component tree,
  // and a visual test that renders a component reaching into it (OutcomeCard ->
  // ScorePopover -> @/components/ui/dialog) needs it to resolve here too.
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src/vendor", import.meta.url)),
    },
  },
  optimizeDeps: {
    include: [
      "@assistant-ui/react",
      "@assistant-ui/react-markdown",
      "idb",
      "lucide-react",
      "mammoth",
      "pdfjs-dist/legacy/build/pdf.mjs",
      "react-markdown",
      "remark-gfm",
    ],
  },
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src/vendor", import.meta.url)),
    },
  },
  optimizeDeps: {
    include: [
      "@assistant-ui/react",
      "@assistant-ui/react-markdown",
      "idb",
      "lucide-react",
      "mammoth",
      "pdfjs-dist/legacy/build/pdf.mjs",
      "react-markdown",
      "remark-gfm",
    ],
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
