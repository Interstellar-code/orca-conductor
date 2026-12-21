import { expect, test, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { BoardScenario, OverviewScenario } from "../../dev/board-fixtures";
import type { JevScenario } from "../../dev/board-jev-fixtures";
import type { ArchiveScenario } from "../../dev/board-archive-fixtures";
import type { BoardTab } from "../../src/shared/board-views";

const harnessFiles = new Map<boolean, string>();
const clock = new Date("2026-12-08T17:00:00Z");
export const BOARD_WIDTHS = [1400, 1100, 800] as const;

export async function openBoardPage(page: Page, { tab, scenario = "running", width = 1400, theme = "dark", feature, production = false, archive, params }: {
  tab?: BoardTab; scenario?: BoardScenario | OverviewScenario | JevScenario | `ui-check${string}` | `archive-evidence${string}` | `evidence${string}`
    | "commands" | `commands-${string}` | `picker-${string}` | "uitest" | `uitest-${string}` | `${"role" | "wizard" | "page"}-ui${string}`;
  width?: number; theme?: "dark" | "light"; feature?: BoardTab; production?: boolean; archive?: ArchiveScenario;
  params?: Record<string, string>;
} = {}): Promise<string[]> {
  let harnessFile = harnessFiles.get(production);
  if (!harnessFile) {
    const { project, workerIndex } = test.info();
    mkdirSync(project.outputDir, { recursive: true });
    const kind = production ? "production" : "fixtures";
    harnessFile = join(project.outputDir, `board-harness-${kind}-${workerIndex}.html`);
    execFileSync(process.execPath, [resolve("dev/build-board-harness.mjs"), harnessFile, kind]);
    harnessFiles.set(production, harnessFile);
  }
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
  await page.clock.setFixedTime(clock);
  await page.setViewportSize({ width, height: 900 });
  const url = pathToFileURL(harnessFile);
  const query = new URLSearchParams({ ...params, scenario, theme });
  if (tab) query.set("tab", tab);
  if (feature) query.set("feature", feature);
  if (archive) query.set("archive", archive);
  url.search = query.toString();
  await page.goto(url.href);
  if (params?.jevDashboard) {
    await expect(page.getByRole("heading", { name: "Conductor sidebar" })).toBeVisible();
  } else if (scenario === "bad-file" || scenario === "missing-file") {
    await expect(page.getByText("This file doesn't point to a software factory.")).toBeVisible();
  } else {
    await expect(page.getByRole("heading", { name: "Software factory", exact: true })).toBeVisible();
    const refresh = page.locator(".fb-header").getByRole("button", { name: "Refresh", exact: true });
    if (feature === "overview" && scenario === "loading") await expect(page.getByRole("status").filter({ hasText: "Loading the factory flow" })).toBeVisible();
    else if (feature === "overview" && scenario === "no-project") await expect(page.getByText(/No project is focused/)).toBeVisible();
    else if (scenario === "loading" || scenario === "bulk-scope-unresolved") await expect(refresh).toHaveAttribute("aria-busy", "true");
    else if (scenario === "no-project") await expect(page.getByText(/Orca no longer knows this project/)).toBeVisible();
    else await expect(refresh).toBeEnabled();
  }
  return errors;
}
