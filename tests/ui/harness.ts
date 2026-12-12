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

/** The panel harness (dev/build-teams-harness.mjs): the real panel on the same fake Orca, Archive data by scenario. */
const panelFile = resolve("dev/panel-harness.html");

/** Archive scenarios dev/fake-orca.js serves: 128 runs in pages of 50, none, a failing first or next page, a page that never
 * answers, a next page held until the key "g" is pressed, and three runs where one's workspace is gone. */
export type ArchiveScenario = "paged" | "empty" | "initial-error" | "next-error" | "loading" | "hold-next" | "hold-error" | "workspace-missing";

export const SIDEBAR_NOW = new Date("2026-12-08T17:00:00Z");
export const SIDEBAR_WIDTHS = [400, 480, 560] as const;

export async function openSidebar(page: Page, {
  tab = "Runs", scenario = "runs-none", width = 480, theme = "dark", params = {}, waitUntilReady = true,
}: { tab?: "Overview" | "Inbox" | "Approvals" | "Runs" | "Teams" | "History"; scenario?: string; width?: number; theme?: "dark" | "light"; params?: Record<string, string>; waitUntilReady?: boolean } = {}): Promise<void> {
  if (!existsSync(panelFile)) throw new Error("dev/panel-harness.html is missing: run npm run test:ui, which builds it first.");
  await page.clock.setFixedTime(SIDEBAR_NOW);
  await page.setViewportSize({ width, height: 1000 });
  const url = pathToFileURL(panelFile);
  url.search = new URLSearchParams({ ...params, sidebar: scenario, theme }).toString();
  await page.goto(url.href);
  if (!waitUntilReady) return;
  await expect(page.getByRole("heading", { name: "Conductor Software Factory" })).toBeVisible();
  if (tab === "Teams" || tab === "History") {
    await page.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: tab }).click();
  } else {
    await page.getByRole("tab", { name: new RegExp(`^${tab}(?:\\s|$)`) }).click();
  }
}

/** Opens History through the staged sidebar's More menu. */
export async function openArchive(page: Page, scenario: ArchiveScenario = "paged", width = 480): Promise<void> {
  await openSidebar(page, { tab: "History", scenario: "shell-stubs", width, params: { archive: scenario } });
}

export type SessionScenario = "none" | "all-ended" | "scope" | "scope-paged" | "sibling";

/** Opens the panel harness on its Session tab with no open sessions (dev/fake-orca.js, ?session=). */
export async function openSession(page: Page, scenario: SessionScenario, selectTab = true, archive = scenario === "scope" ? "scope" : ""): Promise<void> {
  if (!existsSync(panelFile)) throw new Error("dev/panel-harness.html is missing: run npm run test:ui, which builds it first.");
  await page.clock.setFixedTime(new Date("2026-12-08T17:00:00Z"));
  await page.setViewportSize({ width: 480, height: 1000 });
  await page.goto(`${pathToFileURL(panelFile).href}?session=${scenario}${archive ? `&archive=${archive}` : ""}`);
  if (selectTab) await page.getByRole("tab", { name: "Session" }).click();
}

export async function setFocus(page: Page, focus: "main" | "feature" | "other" | "none"): Promise<void> {
  await page.evaluate((value) => {
    const harness = window as unknown as { __setFocus(value: string): void };
    harness.__setFocus(value);
  }, focus);
  if (focus === "none") await expect(page.locator(".stick .tiny.muted.ellipsis")).toHaveCount(0);
  else await expect(page.getByText(new RegExp(`· ${focus} · main$`))).toBeVisible();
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
