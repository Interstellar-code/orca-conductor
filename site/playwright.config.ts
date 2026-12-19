import { defineConfig, devices } from "@playwright/test";

// The site is served by "npm run preview" from dist/, built with the same BASE_PATH as this run:
//   BASE_PATH=/sub/ SITE_URL=https://example.com npm run build && BASE_PATH=/sub/ npm run test:ui
const PORT = 47841;
const base = process.env.BASE_PATH || "/";

// --ignore-lock lets the run start while a preview of the same folder is already open for looking at the site.
export default defineConfig({
  testDir: "tests",
  testMatch: "**/*.pw.ts",
  outputDir: "tests/.output",
  // The pages are static, so the files run side by side; the demo files are large, so keep the count moderate.
  fullyParallel: true,
  workers: 4,
  forbidOnly: true,
  reporter: [["list"]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    ...devices["Desktop Chrome"],
    viewport: { width: 1360, height: 900 },
    trace: "off",
  },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
  webServer: {
    command: `npm run preview -- --port ${PORT} --host 127.0.0.1 --ignore-lock`,
    url: `http://127.0.0.1:${PORT}${base}`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
