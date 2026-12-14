import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { BoardScenario, OverviewScenario } from "../../dev/board-fixtures";
import type { BoardTab } from "../../src/shared/board-views";

let harnessFile: string | undefined;
const clock = new Date("2026-12-08T17:00:00Z");
export const BOARD_WIDTHS = [1400, 1100, 800] as const;

export async function openBoardPage(page: Page, { tab, scenario = "running", width = 1400, theme = "dark", feature }: {
  tab?: BoardTab; scenario?: BoardScenario | OverviewScenario; width?: number; theme?: "dark" | "light"; feature?: "overview";
} = {}): Promise<string[]> {
  if (!harnessFile) {
    const { project, workerIndex } = test.info();
    mkdirSync(project.outputDir, { recursive: true });
    const output = join(project.outputDir, `board-harness-worker-${workerIndex}.html`);
    execFileSync(process.execPath, [resolve("dev/build-board-harness.mjs"), output]);
    harnessFile = output;
  }
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.clock.setFixedTime(clock);
  await page.setViewportSize({ width, height: 900 });
  const url = pathToFileURL(harnessFile);
  const params = new URLSearchParams({ scenario, theme });
  if (tab) params.set("tab", tab);
  if (feature) params.set("feature", feature);
  url.search = params.toString();
  await page.goto(url.href);
  if (scenario === "bad-file" || scenario === "missing-file") {
    await expect(page.getByText("This file doesn't point to a software factory.")).toBeVisible();
  } else {
    await expect(page.getByRole("heading", { name: "Software factory", exact: true })).toBeVisible();
    const refresh = page.getByRole("button", { name: "Refresh", exact: true });
    if (feature === "overview" && scenario === "loading") await expect(page.getByRole("status").filter({ hasText: "Loading the factory flow" })).toBeVisible();
    else if (feature === "overview" && scenario === "no-project") await expect(page.getByText(/No project is focused/)).toBeVisible();
    else if (scenario === "loading") await expect(refresh).toHaveAttribute("aria-busy", "true");
    else if (scenario === "no-project") await expect(page.getByText(/Orca no longer knows this project/)).toBeVisible();
    else await expect(refresh).toBeEnabled();
    if (feature === "overview" && scenario === "tip-dismissed") await page.getByRole("button", { name: "Hide this tip" }).click();
  }
  return errors;
}
