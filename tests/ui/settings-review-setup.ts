import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Page } from "@playwright/test";
import { buildSync } from "esbuild";
import type { settingsReviewHost as SettingsReviewHost } from "../../dev/settings-review-host";
import { commandNow } from "../../dev/board-commands-fixtures";
import type { commandsWorkerFixture } from "./commands-worker-fixture";
import { openBoardPage } from "./board-harness";
import { openSidebar } from "./harness";

type Schedule = (callback: () => void, delay: number) => NodeJS.Timeout;

export async function setup(board: Page, sidebar: Page, width = 1400, { scenario = "settings", schedule }: { scenario?: "settings" | "agents"; schedule?: Schedule } = {}) {
  const root = await mkdtemp(join(tmpdir(), "board-settings-ui-"));
  const requests = new Set<Promise<unknown>>();
  const bundle = join(root, "host.mjs");
  // Replace only the bundled host's timer, not Playwright's retry and timeout machinery.
  buildSync({
    entryPoints: ["dev/settings-review-host.ts"], outfile: bundle, bundle: true, platform: "node", format: "esm", logLevel: "silent",
    ...(schedule && {
      define: { setTimeout: "scheduleHostTimer" },
      banner: { js: "let scheduleHostTimer = globalThis.setTimeout; export function setScheduler(next) { scheduleHostTimer = next; }" },
    }),
  });
  // Playwright's loader cannot import the worker's JSON dependency; load an isolated Node bundle instead.
  const { settingsReviewHost, setScheduler } = await import(pathToFileURL(bundle).href) as {
    settingsReviewHost: typeof SettingsReviewHost; setScheduler?: (schedule: Schedule) => void;
  };
  if (schedule) setScheduler!(schedule);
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
  const request = async (name: string, input: unknown, surface: "board" | "sidebar") => {
    const work = Promise.resolve(host.request(name, input, surface));
    requests.add(work);
    try { return await work; } finally { requests.delete(work); }
  };
  const bind = (page: Page, surface: "board" | "sidebar") => page.exposeFunction("__settingsWorker", (name: string, input: unknown) => {
    if (name === "api.factorySettings") return host.settings();
    if (name === "api.openConductorPanel") { sidebarOpened++; return null; }
    return request(name, input, surface);
  });
  await bind(board, "board"); await bind(sidebar, "sidebar");
  await openSidebar(sidebar, { params: { review: "settings" }, clock: null });
  await openBoardPage(board, { tab: "settings", feature: "settings", scenario, width });
  return { root, host, get sidebarOpened() { return sidebarOpened; }, async close() {
    await Promise.allSettled([...requests]);
    host.stop();
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  } };
}

export async function setupCommands(board: Page, sidebar: Page, { width = 1400, sidebarWidth = 480,
  theme = "dark", used, fileRuntime, live }: { width?: number; sidebarWidth?: number; theme?: "dark" | "light"; used?: boolean; fileRuntime?: boolean; live?: boolean } = {}) {
  const temp = await realpath(await mkdtemp(join(tmpdir(), "board-commands-ui-")));
  const bundle = join(temp, "commands-host.mjs");
  let host: Awaited<ReturnType<typeof commandsWorkerFixture>> | undefined;
  const requests = new Set<Promise<unknown>>();
  try {
    buildSync({ entryPoints: ["tests/ui/commands-worker-fixture.ts"], outfile: bundle, bundle: true, platform: "node",
      format: "esm", logLevel: "silent", define: { "Date.now": "__conductorCommandFixtureNow" },
      banner: { js: `let __conductorCommandFixtureTime = ${Date.parse(commandNow)}; const __conductorCommandFixtureNow = () => __conductorCommandFixtureTime; export function setWorkerTime(next) { __conductorCommandFixtureTime = next; }` },
    });
    const module = await import(pathToFileURL(bundle).href) as {
      commandsWorkerFixture: typeof commandsWorkerFixture; setWorkerTime(time: number): void;
    };
    const sidebarErrors: string[] = [];
    sidebar.on("pageerror", error => sidebarErrors.push(error.message));
    sidebar.on("console", message => { if (message.type() === "error") sidebarErrors.push(message.text()); });
    host = await module.commandsWorkerFixture(temp, (event, value, panel) => {
      if (event === "changed") void board.evaluate(() => {
        (window as unknown as { __boardFixture: { changed(): void } }).__boardFixture.changed();
      }).catch(() => {});
      if (!panel || panel === "sidebar") void sidebar.evaluate(({ event, value }) => {
        (window as unknown as { __settingsEvent?: (event: string, value: unknown) => void }).__settingsEvent?.(event, value);
        if (event === "changed") window.dispatchEvent(new Event("focus"));
      }, { event, value }).catch(() => {});
    }, { used, fileRuntime, live });
    const request = async (name: string, input: unknown, surface: "board" | "sidebar") => {
      const work = host!.request(name, input, surface);
      requests.add(work);
      try { return await work; } finally { requests.delete(work); }
    };
    const bind = (page: Page, surface: "board" | "sidebar") =>
      page.exposeFunction("__settingsWorker", (name: string, input: unknown) => request(name, input, surface));
    await bind(board, "board");
    if (live) await board.exposeFunction("__jevWorker", (name: string, input: unknown) => request(name, input, "board"));
    await bind(sidebar, "sidebar");
    // Command proposals are a typed branch of the settings review; launch handlers still have a distinct authority.
    await sidebar.exposeFunction("__commandsWorker", (name: string, input: unknown) => request(name, input, "sidebar"));
    await openSidebar(sidebar, { params: { review: "settings" }, width: sidebarWidth, theme });
    const errors = await openBoardPage(board, { tab: "settings", feature: "settings", scenario: "commands-open", width, theme, production: true });
    const fixture = host;
    return { host: fixture, errors, sidebarErrors, setTime(seconds: number) { module.setWorkerTime(Date.parse(commandNow) + seconds * 1000); },
      async close() { await Promise.all([board.close(), sidebar.close()]); await Promise.allSettled(requests); await fixture.stop(); await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); } };
  } catch (error) {
    await Promise.all([board.close(), sidebar.close()]);
    await Promise.allSettled(requests);
    await host?.stop();
    await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    throw error;
  }
}
