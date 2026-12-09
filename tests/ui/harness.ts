import { expect, type Locator, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The run-report harness that npm run test:ui builds first (dev/build-harness.mjs): the real report on a fake Orca. */
const harnessFile = resolve("dev/run-harness.html");

/** The fixtures are dated relative to the page clock, so a fixed clock keeps "ago" text and screenshots stable. */
export const NOW = new Date("2026-11-16T12:00:00Z");

/** Opens one fixture run in the report and waits until it has loaded. */
export async function openRun(page: Page, run: string, theme: "dark" | "light" = "dark"): Promise<void> {
  if (!existsSync(harnessFile)) throw new Error("dev/run-harness.html is missing: run npm run test:ui, which builds it first.");
  await page.clock.setFixedTime(NOW);
  await page.goto(`${pathToFileURL(harnessFile).href}?run=${encodeURIComponent(run)}&theme=${theme}`);
  await expect(page.getByText("Loading the run")).toHaveCount(0);
}

/** Compares a part of the page with its screenshot reference; macOS only, since fonts and rendering differ per OS. */
export async function expectLook(page: Page, target: Locator, name: string): Promise<void> {
  if (process.platform !== "darwin") return;
  await page.mouse.move(0, 0);
  await expect(target).toHaveScreenshot(name);
}

/** Fails when the page scrolls sideways: content wider than the viewport. */
export async function expectNoSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page is wider than the viewport").toBeLessThanOrEqual(0);
}
