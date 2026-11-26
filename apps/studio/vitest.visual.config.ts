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
 */
// The CodeHeader PR imports `@assistant-ui/react-markdown` and `lucide-react`
// into the Studio module graph. Vitest Browser Mode pre-bundles deps lazily on
// first import, which mid-run triggers "optimized dependencies changed →
// reloading" and destabilises the Chromium iframe ("iframe did not become
// ready within 60000ms"). Pre-bundle them up front so the optimized set is
// stable for the whole visual run (see the vite reload warning in CI).
export default defineConfig({
  optimizeDeps: {
    include: ["@assistant-ui/react", "@assistant-ui/react-markdown", "lucide-react"],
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
