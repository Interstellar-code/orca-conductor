import type { Page } from "@playwright/test";
import { buildSync } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { JevScenario } from "../../dev/board-jev-fixtures";
import type { SettingsPatch } from "../../src/shared/board-settings";
import type { jevHost } from "./jev-setup";

export async function bind(page: Page, scenario: JevScenario, verified: boolean, sidebar?: Page, board?: Page) {
  const root = await mkdtemp(join(tmpdir(), "jev-settings-"));
  const file = join(root, "host.mjs");
  buildSync({ entryPoints: ["tests/ui/jev-setup.ts"], outfile: file, platform: "node", format: "esm", bundle: true });
  // Playwright cannot import the worker's JSON dependency directly; load the isolated Node bundle.
  const module = await import(pathToFileURL(file).href) as { jevHost: typeof jevHost };
  const host = await module.jevHost(root, scenario, verified, (event, value) => {
    if (event === "changed" && board) void board.evaluate(() => {
      const frame = window as unknown as { __boardFixture?: { changed(): void } };
      frame.__boardFixture?.changed();
    }).catch(() => {});
    if (sidebar) void sidebar.evaluate(({ event, value }) => {
      const frame = window as unknown as { __settingsEvent?: (event: string, value: unknown) => void };
      frame.__settingsEvent?.(event, value);
    }, { event, value }).catch(() => {});
  });
  await page.exposeFunction("__jevWorker", (name: string, input: unknown) => host.request(name, input, "dashboard"));
  if (verified) await page.exposeFunction("__jevPropose", async (patches: SettingsPatch[]) => {
    if (!board) throw new Error("This fixture has no board.");
    return board.evaluate(async patches => {
      const view = await window.orca.plugin.request("api.factorySettings", { projectId: "web" }) as { revision: string };
      const result = await window.orca.plugin.request("api.settingsReview", { projectId: "web", revision: view.revision, patches }) as { ok: boolean };
      return result.ok;
    }, patches);
  });
  let releaseStatus: (() => void) | undefined;
  let statusHold: Promise<void> | undefined;
  if (board) await board.exposeFunction("__jevWorker", async (name: string, input: unknown) => {
    if (name === "api.jevStatus" && statusHold) await statusHold;
    return host.request(name, input, "board");
  });
  let releaseRead: (() => void) | undefined;
  let hold: Promise<void> | undefined;
  for (const surface of ["sidebar", "board"] as const) {
    const frame = surface === "sidebar" ? sidebar : board;
    await frame?.exposeFunction("__settingsWorker", async (name: string, input: unknown) => {
      if (name !== "api.factorySettings") return host.review.request(name, input, surface);
      if (hold) await hold;
      return host.review.settings();
    });
  }
  return {
    host,
    holdSettings() { hold = new Promise(resolve => { releaseRead = resolve; }); },
    resumeSettings() { releaseRead?.(); hold = undefined; },
    holdStatus() { statusHold = new Promise(resolve => { releaseStatus = resolve; }); },
    resumeStatus() { releaseStatus?.(); statusHold = undefined; },
    async close() { releaseRead?.(); releaseStatus?.(); host.stop(); await rm(root, { force: true, recursive: true }); },
  };
}
