import { defineConfig, devices } from "@playwright/test";

// Browser tests of the UI harness pages (dev/*-harness.html, fake Orca). Run with npm run test:ui, which builds the
// plugin and the harness first. Screenshot references are taken on macOS (fonts differ per OS); elsewhere they are
// skipped (expectLook in tests/ui/harness.ts) while the text, ARIA structure and layout checks still run.
export default defineConfig({
  testDir: "tests/ui",
  testMatch: "**/*.pw.ts",
  fullyParallel: true,
  reporter: [["list"], ["html", { open: "never", outputFolder: "dev/playwright-report" }]],
  outputDir: "dev/playwright-results",
  use: { ...devices["Desktop Chrome"], viewport: { width: 1400, height: 1000 }, locale: "en-US", timezoneId: "UTC", colorScheme: "dark" },
  expect: {
    toHaveScreenshot: { maxDiffPixelRatio: 0.01, animations: "disabled", pathTemplate: "tests/ui/__snapshots__/{arg}-{platform}{ext}" },
    toMatchAriaSnapshot: { pathTemplate: "tests/ui/__snapshots__/{arg}{ext}" },
  },
});
