import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "@playwright/test";
import { buildSync } from "esbuild";
import type { settingsReviewHost as SettingsReviewHost } from "../../dev/settings-review-host";
import { openBoardPage } from "./board-harness";
import { openSidebar } from "./harness";

export async function setup(board: Page, sidebar: Page, width = 1400, scenario: "settings" | "agents" = "settings") {
  const root = await mkdtemp(join(tmpdir(), "board-settings-ui-"));
  const bundle = join(root, "host.mjs");
  buildSync({ entryPoints: ["dev/settings-review-host.ts"], outfile: bundle, bundle: true, platform: "node", format: "esm", logLevel: "silent" });
  // Playwright's loader cannot import the worker's JSON dependency; load an isolated Node bundle instead.
  const { settingsReviewHost } = await import(pathToFileURL(bundle).href) as { settingsReviewHost: typeof SettingsReviewHost };
  const host = settingsReviewHost(root, (event, value) => {
    if (event === "changed") void board.evaluate(() => {
      (window as unknown as { __boardFixture: { changed(): void } }).__boardFixture.changed();
    }).catch(() => {});
    void sidebar.evaluate(({ event, value }) => {
      const frame = window as unknown as { __settingsEvent?: (event: string, value: unknown) => void };
      frame.__settingsEvent?.(event, value);
    }, { event, value }).catch(() => {});
  });
  let sidebarOpened = 0;
  const bind = (page: Page, surface: "board" | "sidebar") => page.exposeFunction("__settingsWorker", (name: string, input: unknown) => {
    if (name === "api.factorySettings") return host.settings();
    if (name === "api.openConductorPanel") { sidebarOpened++; return null; }
    return host.request(name, input, surface);
  });
  await bind(board, "board"); await bind(sidebar, "sidebar");
  await openSidebar(sidebar, { params: { review: "settings" }, clock: null });
  await openBoardPage(board, { tab: "settings", feature: "settings", scenario, width });
  return { root, host, get sidebarOpened() { return sidebarOpened; }, async close() { host.stop(); await rm(root, { recursive: true, force: true }); } };
}
