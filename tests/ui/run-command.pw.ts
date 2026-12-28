import { expect, test, type Page } from "@playwright/test";
import { build } from "esbuild";
import { runCommandFixtures, runCommandId } from "../../dev/run-command-fixtures";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { openBoardPage } from "./board-harness";
import { openRun, expectLook, expectNoSideScroll } from "./harness";
import type { BoardScenario } from "../../dev/board-fixtures";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { commandsWorkerFixture } from "./commands-worker-fixture";

for (const scenario of ["menu", "readonly-frame", "ended", "archived-lite"]) {
  test(`standalone run command ${scenario}`, async ({ page }) => {
    await openRun(page, `runcmd-${scenario}`);
    const trigger = page.getByRole("button", { name: "Run command", exact: true });
    if (scenario === "archived-lite" || scenario === "ended") {
      await expect(page.getByText("Commands run only in live runs. This run has ended.", { exact: true })).toBeVisible();
      if (scenario === "archived-lite") await expect(trigger).toHaveCount(0);
      else await expect(trigger).toBeDisabled();
      return;
    }
    await trigger.click();
    const command = page.getByRole("menuitem", { name: /typecheck/ });
    if (scenario === "readonly-frame") {
      await expect(command).toBeDisabled();
      await expect(page.getByText("Run commands are unavailable until owner verification and recovery are supported.")).toBeVisible();
    } else await expect(command).toBeEnabled();
    await expect(page.getByRole("button", { name: "Decline", exact: true })).toHaveCount(0);
  });
}

test("standalone proposes a selected command without approving it", async ({ page }) => {
  await openRun(page, "runcmd-declined");
  const requests: { name: string; input: unknown }[] = [];
  await page.exposeBinding("__observeCommand", (_source, name: string, input: unknown) => { requests.push({ name, input }); });
  await page.evaluate(() => {
    const request = window.orca.plugin.request.bind(window.orca.plugin);
    window.orca.plugin.request = async <T,>(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<T> => {
      if (name === "api.proposeRunCommand" || name === "api.commandRunNow") await Reflect.get(window, "__observeCommand")(name, input);
      return request(name, input, options);
    };
  });
  await page.getByRole("button", { name: "Run command", exact: true }).click();
  await page.getByRole("menuitem", { name: /typecheck/ }).click();
  await expect(page.getByText("Waiting for your approval in the sidebar.", { exact: true })).toBeVisible();
  expect(requests).toEqual([{ name: "api.proposeRunCommand", input: { runId: runCommandId, commandId: "typecheck", expectedRevision: "run-command-fixture-revision", operationId: expect.stringMatching(/^[\da-f-]{36}$/) } }]);
});

test("standalone shows Board navigation refusal", async ({ page }) => {
  await page.goto(pathToFileURL(`${process.cwd()}/dev/run-harness.html`).href + "?run=runcmd-passed&reportLinks=ready");
  await page.getByRole("button", { name: "See it in Activity →" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Board refused" })).toBeVisible();
});

for (const width of [400, 1100]) {
  test(`sidebar shows full command and canonical directory at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(pathToFileURL(`${process.cwd()}/dev/panel-harness.html`).href + "?review=command&run=runcmd-pending-approval");
    const preview = page.getByRole("region", { name: "Run this command?" });
    const snapshot = runCommandFixtures["runcmd-pending-approval"]!.review!;
    await expect(preview.locator("pre")).toBeVisible();
    expect(await preview.locator("pre").textContent()).toBe(snapshot.line);
    await expect(preview.getByText(snapshot.cwd, { exact: true })).toBeVisible();
    await expect(preview.getByRole("button", { name: "Run command", exact: true })).toBeEnabled();
    await expectNoSideScroll(page);
    await preview.getByRole("button", { name: "Decline", exact: true }).click();
    await expect(page.getByText("Command declined.", { exact: true })).toBeVisible();
  });
}

for (const surface of ["board", "report"] as const) {
  for (const scenario of ["ended", "cancelled"] as const) {
    for (const theme of ["light", "dark"] as const) {
      test(`${surface} ${scenario} command stays focusable and inactive in ${theme}`, async ({ page }) => {
        const proposals: unknown[] = [];
        await page.exposeBinding("__observeEndedProposal", (_source, input: unknown) => { proposals.push(input); });
        await page.addInitScript(() => {
          Object.defineProperty(window, "__runCommandWorker", { value: (name: string, input: unknown) => {
            if (name === "api.proposeRunCommand") {
              Reflect.get(window, "__observeEndedProposal")(input);
              return { ok: false, error: { code: "ended", message: "Commands run only in live runs. This run has ended." } };
            }
            if (name === "api.runCommandMenu") return { ok: true, menu: Reflect.get(window, "__endedCommandMenu") };
            if (name === "api.runCommandStatus") return { ok: true, status: null };
            throw new Error(`Unexpected command request: ${name}`);
          }, configurable: true });
          Reflect.set(window, "__endedCommandMenu", { runId: "R08D3B5E2", revision: "ended-revision", commands: [{ id: "unit", name: "unit", line: "npm run unit", scope: null, timeoutMinutes: 10 }], busy: null, state: "ready" });
        });
        if (surface === "board") await openBoardPage(page, { scenario: `runcmd-${scenario}` as BoardScenario, theme });
        else await openRun(page, `runcmd-${scenario}`, theme);
        const trigger = page.getByRole("button", { name: "Run command", exact: true });
        await expect(trigger).toHaveAttribute("aria-disabled", "true");
        await expect(trigger).toHaveCSS("opacity", "0.5");
        await expect(trigger).toHaveCSS("cursor", "default");
        const borderColor = await trigger.evaluate((element) => getComputedStyle(element).borderColor);
        await trigger.hover();
        await expect(trigger).toHaveCSS("border-color", borderColor);
        await expect(page.getByText("Commands run only in live runs. This run has ended.", { exact: true })).toBeVisible();
        await trigger.focus();
        await expect(trigger).toBeFocused();
        await page.keyboard.press("Enter");
        await page.keyboard.press("Space");
        await trigger.click({ force: true });
        await expect(page.getByRole("menu", { name: "Run a command in this run" })).toHaveCount(0);
        expect(proposals).toEqual([]);
      });
    }
  }
}

for (const surface of ["board", "report"] as const) {
  for (const decision of ["accept", "refuse"] as const) {
    test(`real worker ${surface} sidebar ${decision} and durable notifications`, async ({ page, context }) => {
      test.setTimeout(90_000);
      const sidebar = await context.newPage();
      const temp = await realpath(await mkdtemp(join(tmpdir(), "run-command-ui-")));
      let host: Awaited<ReturnType<typeof commandsWorkerFixture>> | undefined;
      const requests = new Set<Promise<unknown>>();
      try {
        const bundle = join(temp, "worker.mjs");
        await build({ entryPoints: ["tests/ui/commands-worker-fixture.ts"], outfile: bundle, bundle: true, platform: "node", format: "esm", logLevel: "silent" });
        // Playwright cannot import the worker's JSON dependency; load the isolated runtime bundle.
        const module = await import(pathToFileURL(bundle).href) as { commandsWorkerFixture: typeof commandsWorkerFixture };
        host = await module.commandsWorkerFixture(temp, (event, value) => {
          if (event === "changed") {
            void page.evaluate((isBoard) => {
              const frame = window as unknown as { __boardFixture?: { changed(): void }; __overviewChanged?: () => void };
              if (isBoard) frame.__boardFixture?.changed(); else frame.__overviewChanged?.();
            }, surface === "board").catch(() => {});
            void sidebar.evaluate(() => (window as unknown as { __overviewChanged?: () => void }).__overviewChanged?.()).catch(() => {});
          } else void sidebar.evaluate(({ event, value }) => (window as unknown as { __settingsEvent?: (name: string, value: unknown) => void }).__settingsEvent?.(event, value), { event, value }).catch(() => {});
        });
        const worker = host;
        const request = async (name: string, input: unknown, via: "board" | "another-board" | "sidebar") => {
          const work = worker.request(name, input, via);
          requests.add(work);
          try { return await work; } finally { requests.delete(work); }
        };
        await page.exposeFunction("__runCommandWorker", (name: string, input: unknown) => request(name, input, surface === "board" ? "board" : "another-board"));
        await sidebar.exposeFunction("__commandsWorker", (name: string, input: unknown) => request(name, input, "sidebar"));
        await sidebar.goto(pathToFileURL(`${process.cwd()}/dev/panel-harness.html`).href + "?sidebar=runs-none&review=command&run=runcmd-pending-approval");
        if (surface === "board") await openBoardRun(page, "runcmd-menu");
        else await openRun(page, "runcmd-menu");
        await page.getByRole("button", { name: "Run command", exact: true }).click();
        await page.getByRole("menuitem", { name: /Unit tests/ }).click();
        const card = sidebar.getByRole("region", { name: "Run this command?" });
        await expect.poll(() => worker.preview).not.toBeNull();
        await expect(card).toBeVisible();
        await expect(card.getByText(worker.worktree, { exact: true })).toBeVisible();
        const preview = worker.preview!;
        if (decision === "refuse") worker.setRunCapability(false);
        await card.getByRole("button", { name: "Run command", exact: true }).click();
        if (decision === "refuse") {
          await expect(sidebar.getByRole("alert").filter({ hasText: /command approval is not|command state is unavailable/i })).toBeVisible();
          expect(worker.terminal).toHaveLength(0);
        } else {
          await expect(sidebar.getByText("Command accepted. Check the Board for the result.")).toBeVisible();
          await expect(page.getByText(/Running Unit tests in R08D3B5E2/)).toBeVisible();
          expect(worker.terminal).toHaveLength(1);
          worker.failNextClose();
          await worker.completeRun(0);
          await expect(page.getByText(/Unit tests passed · exit 0/)).toBeVisible();
          expect((await worker.runResults.verifiedExecutions())[0]?.phase).toBe("closing");
          await page.getByRole("button", { name: "Run command", exact: true }).click();
          const item = page.getByRole("menuitem", { name: /Unit tests/ });
          await expect(item).toBeDisabled();
          worker.setRunTerminated(true);
          await expect.poll(async () => {
            try { await worker.runService.recover(); return "recovered"; }
            catch (error) {
              if (!(error instanceof Error) || error.name !== "WorkLockBusyError") throw error;
              return "busy";
            }
          }, { intervals: [100, 250], timeout: 15_000 }).toBe("recovered");
          expect(await worker.runResults.verifiedExecutions()).toEqual([]);
          await expect(item).toBeEnabled();
          expect(worker.terminal).toHaveLength(1);
        }
        const replay = await worker.request("api.commandRunNow", { projectId: preview.projectId, requestId: preview.requestId, token: preview.token, approve: true }, "sidebar");
        expect(replay).toMatchObject({ ok: false });
        expect(worker.terminal).toHaveLength(decision === "accept" ? 1 : 0);
      } finally {
        await Promise.all([page.close(), sidebar.close()]);
        await Promise.allSettled(requests);
        await host?.stop();
        await rm(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      }
    });
  }
}

const openBoardRun = (page: Page, scenario: string) => openBoardPage(page, {
  scenario: scenario as BoardScenario,
  params: { route: JSON.stringify({ tab: "runs", run: runCommandId }) },
});

const statusCopy: Record<string, string> = {
  running: "Running unit in R08D3B5E2's worktree…", passed: "unit passed · exit 0 · 52s.",
  failed: "unit failed · exit 1 · 1m 04s. Its terminal is still open.", "timed-out": "unit timed out after 10 min.",
  unclear: "unit ended with no result. Its terminal is still open.", cancelled: "unit was stopped because the run ended.",
  interrupted: "unit was interrupted when the worker restarted.", busy: "A command is already running in this worktree.",
  "refused-gone": "That command is no longer in Settings › Commands.", "no-worktree": "This run's worktree is not there any more.",
  "host-error": "Orca could not open a terminal: Terminal unavailable.", "pending-approval": "Waiting for your approval in the sidebar.",
  held: "This command is on hold until its previous process is confirmed stopped.", declined: "Command declined.",
  expired: "Approval expired. Request it again.", stale: "The command or run changed. Request it again.",
  "state-unavailable": "Command state is unavailable. Restore it before running commands.",
};

for (const [scenario, text] of Object.entries(statusCopy)) {
  test(`Board shows ${scenario} command status`, async ({ page }) => {
    await openBoardRun(page, `runcmd-${scenario}`);
    await expect(page.getByText(text, { exact: true })).toBeVisible();
    if (scenario === "running" || scenario === "pending-approval") {
      await expect(page.getByRole("button", { name: "See it in Activity →" })).toHaveCount(0);
    }
  });
}

const menuCopy: Record<string, string> = {
  loading: "Loading commands…", empty: "No commands yet. Add one in Settings › Commands.",
  "read-error": "Could not read the run.", "no-project": "This project is not available on this Mac.",
  "readonly-frame": "Run commands are unavailable until owner verification and recovery are supported.",
  "board-no-principal": "Run commands are unavailable until owner verification and recovery are supported.",
  "disabled-untrusted": "Run commands are unavailable until owner verification and recovery are supported.",
};

for (const width of [1400, 1100, 800, 400]) {
  for (const scenario of Object.keys(runCommandFixtures)) {
    test(`run command matrix ${scenario} at ${width}px`, async ({ page }) => {
      const key = scenario.slice("runcmd-".length);
      const theme = width === 1100 || width === 400 ? "light" : "dark";
      const report = key === "readonly-frame";
      const errors = report ? [] : await openBoardPage(page, { scenario: scenario as BoardScenario, width, theme });
      if (report) {
        await page.setViewportSize({ width, height: 900 });
        await openRun(page, scenario, theme, new Date("2026-12-08T17:00:00Z"));
      }
      let surface = page.locator(report ? ".run-command" : ".board-runs-toolbar");
      if (key === "activity-row") {
        surface = page.getByRole("region", { name: "Activity" });
        await expect(surface.getByText(`${runCommandId} · run by you from Runs`)).toBeVisible();
        await expect(surface).not.toContainText("R8D3B5E2 · run by you from Runs");
      } else if (key === "archived-lite") {
        surface = page.locator(".board-runs-actions");
        await expect(surface.getByText("Commands run only in live runs. This run has ended.")).toBeVisible();
        await expect(page.getByRole("button", { name: "Run command", exact: true })).toHaveCount(0);
      } else {
        const trigger = surface.getByRole("button", { name: "Run command", exact: true });
        if (key === "ended" || key === "cancelled") {
          await expect(trigger).toBeDisabled();
          await expect(surface.getByText("Commands run only in live runs. This run has ended.")).toBeVisible();
        } else if (menuCopy[key] || !statusCopy[key]) {
          await trigger.click();
          surface = page.getByRole("menu", { name: "Run a command in this run" });
          if (key === "read-error") await expect(surface.getByRole("alert")).toContainText(menuCopy[key]!);
          else await expect(surface.getByText(menuCopy[key] ?? "Run a command in this run", { exact: true })).toBeVisible();
          if (key === "manage-hidden") await expect(surface.getByRole("menuitem", { name: "Manage commands in Settings →" })).toHaveCount(0);
          if (key === "menu" || key === "long-text") await expect(surface.getByRole("menuitem", { name: /typecheck/ })).toBeVisible();
        } else {
          await expect(surface.getByText(statusCopy[key]!, { exact: true })).toBeVisible();
        }
      }
      const reference = `run-command-${key}-${width}`;
      await expect(surface).toMatchAriaSnapshot({ name: `${reference}.aria.yml` });
      if (key === "activity-row" && process.platform === "darwin") {
        // The shared ratio can miss a stale run ID in the full Activity region.
        await page.mouse.move(0, 0);
        await expect(surface).toHaveScreenshot(`${reference}.png`, { maxDiffPixels: 0 });
      } else {
        await expectLook(page, surface, `${reference}.png`);
      }
      await expectNoSideScroll(page);
      await expect(page.locator("body")).not.toContainText(/\b(?:Jev|Ubuntu)\b/i, { useInnerText: true });
      expect(errors).toEqual([]);
    });
  }
}

test("Board command result opens itemless Commands Activity and returns to Runs", async ({ page }) => {
  const errors = await openBoardRun(page, "runcmd-activity-row");
  await page.getByRole("button", { name: "Verify the release candidate →" }).click();
  await page.getByRole("button", { name: "See it in Activity →" }).click();
  await expect(page.getByRole("heading", { name: "Activity for this run · 1" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Commands", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText(`${runCommandId} · run by you from Runs`)).toBeVisible();
  await page.getByRole("button", { name: /Back to Runs/ }).click();
  await expect(page.getByRole("button", { name: "See it in Activity →" })).toBeVisible();
  expect(errors).toEqual([]);
});

for (const transport of [false, true]) {
  test(`Board shows delayed ${transport ? "transport error" : "proposal refusal"} after Escape`, async ({ page }) => {
    const inputs: unknown[] = [];
    await page.exposeBinding("__delayedProposal", (_source, input) => {
      inputs.push(input);
      if (transport) throw new Error("Worker connection closed.");
      return { ok: false, error: { code: "stale", message: "The command or run changed. Request it again." } };
    });
    await openBoardRun(page, "runcmd-menu");
    await page.evaluate(() => {
      const original = window.orca.plugin.request.bind(window.orca.plugin);
      window.orca.plugin.request = (name, input, options) => {
        if (name !== "api.proposeRunCommand") return original(name, input, options);
        const deferred = (Promise as PromiseConstructor & { withResolvers(): { promise: Promise<void>; resolve(): void } }).withResolvers();
        Object.assign(window, { releaseProposal: deferred.resolve });
        return deferred.promise.then(() => Reflect.get(window, "__delayedProposal")(input));
      };
    });
    const trigger = page.getByRole("button", { name: "Run command", exact: true });
    await trigger.click();
    await page.getByRole("menuitem", { name: /typecheck/ }).click();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await page.evaluate(() => Reflect.get(window, "releaseProposal")());
    const alert = page.getByRole("alert").filter({ hasText: transport ? "Worker connection closed." : "The command or run changed. Request it again." });
    await expect(alert).toBeVisible();
    await trigger.click();
    await expect(alert).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /typecheck/ })).toBeEnabled();
    expect(inputs).toHaveLength(1);
  });
}

test("Board waits for the matching approval and clears status on leaving Runs", async ({ page }) => {
  await openBoardRun(page, "runcmd-menu");
  await page.evaluate(() => {
    const request = window.orca.plugin.request.bind(window.orca.plugin);
    window.orca.plugin.request = async <T,>(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<T> => {
      if (name === "api.proposeRunCommand") {
        const { operationId } = input as { operationId: string };
        Object.assign(window, { operationId });
        return { ok: true, requestId: operationId } as T;
      }
      if (name === "api.runCommandStatus" && Reflect.has(window, "runStatus")) {
        return { ok: true, status: Reflect.get(window, "runStatus") } as T;
      }
      return request(name, input, options);
    };
  });
  const trigger = page.getByRole("button", { name: "Run command", exact: true });
  await trigger.click();
  const item = page.getByRole("menuitem", { name: /typecheck/ });
  await item.click();
  const waiting = page.getByText("Waiting for your approval in the sidebar.", { exact: true });
  await expect(waiting).toBeVisible();
  await trigger.click();
  const status = runCommandFixtures["runcmd-declined"]!.status!;
  const publish = (matching: boolean) => page.evaluate(({ status, matching }) => {
    Object.assign(window, { runStatus: { ...status, invocationId: matching ? Reflect.get(window, "operationId") : status.invocationId } });
    const host = window as unknown as { __boardFixture: { changed(): void } };
    host.__boardFixture.changed();
  }, { status, matching });
  await publish(false);
  await expect(item).toBeDisabled();
  await expect(waiting).toBeVisible();
  await publish(true);
  const declined = page.getByRole("alert").filter({ hasText: "Command declined." });
  await expect(declined).toBeVisible();
  await expect(item).toBeEnabled();
  await page.getByRole("button", { name: "Overview", exact: true }).click();
  await expect(declined).toBeHidden();
});

let menuBundle: { js: string; css: string };
async function mountMenu(page: Page, scenario: string, handler?: (name: string, input: unknown) => unknown) {
  menuBundle ??= await build({
    stdin: { contents: `import React from "react"; import { createRoot } from "react-dom/client";
      import { RunCommandMenu } from "./src/ui/run/run-command-menu";
      import "./src/ui/styles.css"; import "./src/ui/run/run.css";
      const scene = new URLSearchParams(location.search).get("scene");
      createRoot(document.querySelector("main")).render(<RunCommandMenu runId="${runCommandId}" ended={scene === "runcmd-ended"}
        manage={scene === "runcmd-manage-hidden" ? undefined : () => { document.querySelector("#result").textContent = "Settings opened"; }} />);`, resolveDir: process.cwd(), loader: "tsx" },
    bundle: true, write: false, outdir: "unused",
  }).then(({ outputFiles }) => ({ js: outputFiles.find(file => file.path.endsWith(".js"))!.text, css: outputFiles.find(file => file.path.endsWith(".css"))!.text }));
  const scene = runCommandFixtures[scenario]!;
  let menuReads = 0;
  await page.exposeBinding("__request", (_source, name: string, input: unknown) => {
    const response = handler?.(name, input);
    if (response !== undefined) return response;
    if (name === "api.runCommandStatus") return { ok: true, status: scene.status };
    if (name === "api.runCommandMenu") {
      menuReads++;
      if (scene.read === "loading") return new Promise(() => {});
      if (scene.read === "error" && menuReads === 1) return { ok: false, error: { code: "read_failed", message: "Could not read commands." } };
      return { ok: true, menu: scene.menu };
    }
    throw new Error(`Unexpected request: ${name}`);
  });
  await page.addInitScript(() => {
    const listeners = new Set<(value: unknown) => void>();
    Object.assign(window, {
      emitRunChange: () => { for (const listener of listeners) listener({ runs: [] }); },
      orca: { locale: "en-US", plugin: {
        request: (...args: unknown[]) => (Reflect.get(window, "__request") as (...args: unknown[]) => unknown)(...args),
        on: (_name: string, listener: (value: unknown) => void) => { listeners.add(listener); return { dispose: () => listeners.delete(listener) }; },
      } },
    });
  });
  await page.route("http://localhost/**", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><html class=dark><main></main><button style='position:fixed;right:20px;bottom:20px'>Outside</button><span id=result></span></html>" }));
  await page.goto(`http://localhost/?scene=${scenario}`);
  await page.addStyleTag({ content: menuBundle.css });
  await page.addScriptTag({ content: menuBundle.js });
  return page.getByRole("button", { name: "Run command", exact: true });
}

for (const [scenario, text] of Object.entries({
  "runcmd-loading": "Loading commands…",
  "runcmd-empty": "No commands yet. Add one in Settings › Commands.",
  "runcmd-running": "running…",
  "runcmd-pending-approval": "Waiting for your approval in the sidebar.",
  "runcmd-disabled-untrusted": "Run commands are unavailable until owner verification and recovery are supported.",
  "runcmd-held": "This command is on hold until its previous process is confirmed stopped.",
  "runcmd-declined": "Command declined.",
  "runcmd-expired": "Approval expired. Request it again.",
  "runcmd-stale": "The command or run changed. Request it again.",
  "runcmd-state-unavailable": "Command state is unavailable. Restore it before running commands.",
})) {
  test(`menu renders ${scenario}`, async ({ page }) => {
    await (await mountMenu(page, scenario)).click();
    await expect(page.getByText(text, { exact: scenario !== "runcmd-running" }).first()).toBeVisible();
    if (["runcmd-running", "runcmd-pending-approval", "runcmd-disabled-untrusted", "runcmd-held", "runcmd-state-unavailable"].includes(scenario)) {
      for (const item of await page.getByRole("menuitem").filter({ has: page.locator("code") }).all()) await expect(item).toBeDisabled();
    }
  });
}

for (const surface of ["board", "report"] as const) {
  test(`${surface} preserves menu focus during delayed worker refresh`, async ({ page }) => {
    if (surface === "board") await openBoardRun(page, "runcmd-menu");
    else await openRun(page, "runcmd-menu");
    await page.evaluate(() => {
      const request = window.orca.plugin.request.bind(window.orca.plugin);
      let delay = false;
      Object.assign(window, { delayCommandRead: () => { delay = true; } });
      window.orca.plugin.request = async <T,>(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<T> => {
        if (delay && name === "api.runCommandMenu") await new Promise(resolve => setTimeout(resolve, 300));
        return request(name, input, options);
      };
    });
    const trigger = page.getByRole("button", { name: "Run command", exact: true });
    await trigger.click();
    const item = page.getByRole("menuitem", { name: /typecheck/ });
    await item.focus();
    await page.evaluate((isBoard) => {
      Reflect.get(window, "delayCommandRead")();
      if (isBoard) (window as unknown as { __boardFixture: { changed(): void } }).__boardFixture.changed();
      else Reflect.get(window, "__overviewChanged")();
    }, surface === "board");
    await expect(item).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    await expect(page.getByRole("menu")).toHaveCount(0);
  });
}

test("untrusted status does not claim journal damage", async ({ page }) => {
  const trigger = await mountMenu(page, "runcmd-disabled-untrusted", name => {
    if (name === "api.runCommandStatus") return { ok: false, error: { code: "disabled-untrusted", message: "Run commands are unavailable until owner verification and recovery are supported." } };
  });
  await expect(page.getByRole("status")).toContainText("Run commands are unavailable until owner verification and recovery are supported.");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await trigger.click();
  await expect(page.getByRole("menu").getByText("Run commands are unavailable until owner verification and recovery are supported.")).toBeVisible();
});

test("damaged command state remains visible", async ({ page }) => {
  await mountMenu(page, "runcmd-menu", name => {
    if (name === "api.runCommandStatus") return { ok: false, error: { code: "command-state-unavailable", message: "Command state is unavailable. Restore it before running commands." } };
  });
  await expect(page.getByRole("alert")).toContainText("Command state is unavailable. Restore it before running commands.");
});
test("transient busy reads retry and recover without a change event", async ({ page }) => {
  let menuReads = 0;
  let statusReads = 0;
  const busy = { ok: false, error: { code: "busy", message: "Command state is busy. Try again." } };
  const trigger = await mountMenu(page, "runcmd-menu", name => {
    if (name === "api.runCommandMenu" && ++menuReads <= 2) return busy;
    if (name === "api.runCommandStatus" && ++statusReads <= 2) return busy;
  });
  await trigger.click();
  await expect(page.getByRole("menu").getByRole("status")).toHaveText("Loading commands…");
  await expect(page.getByRole("menuitem", { name: /typecheck/ })).toBeEnabled();
  await expect.poll(() => statusReads).toBeGreaterThanOrEqual(3);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("transient busy stops retrying and offers manual retry", async ({ page }) => {
  let available = false;
  let reads = 0;
  const trigger = await mountMenu(page, "runcmd-menu", name => {
    if (name === "api.runCommandMenu" && !available) { reads++; return { ok: false, error: { code: "busy", message: "Command state is busy. Try again." } }; }
  });
  await trigger.click();
  await expect(page.getByRole("alert")).toContainText("Command state is busy. Try again.");
  expect(reads).toBe(4);
  available = true;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("menuitem", { name: /typecheck/ })).toBeEnabled();
});
test("menu retry, Settings handoff and focus restoration", async ({ page }) => {
  const trigger = await mountMenu(page, "runcmd-read-error");
  await trigger.click();
  await expect(page.getByRole("alert")).toContainText("Could not read commands.");
  const retry = page.getByRole("button", { name: "Retry" });
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: /typecheck/ })).toBeVisible();
  const items = page.getByRole("menuitem").filter({ has: page.locator("code") });
  await expect(items).toHaveCount(4);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole("button", { name: "Outside" }).click();
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await page.getByRole("menuitem", { name: "Manage commands in Settings →" }).click();
  await expect(page.getByText("Settings opened")).toBeVisible();
});

test("ended menu cannot open", async ({ page }) => {
  const trigger = await mountMenu(page, "runcmd-ended");
  await expect(trigger).toBeDisabled();
  await trigger.press("Enter");
  await expect(page.getByRole("menu")).toBeHidden();
  await expect(page.getByText("Commands run only in live runs. This run has ended.")).toBeVisible();
});

test("settings link is omitted when unregistered", async ({ page }) => {
  await (await mountMenu(page, "runcmd-manage-hidden")).click();
  await expect(page.getByRole("menuitem")).toHaveCount(4);
  await expect(page.getByRole("menuitem", { name: "Manage commands in Settings →" })).toHaveCount(0);
});

test("long menu text fits with an exact title", async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await (await mountMenu(page, "runcmd-long-text")).click();
  const [command] = runCommandFixtures["runcmd-long-text"]!.menu.commands;
  const line = page.getByRole("menuitem").first().locator("code");
  await expect(line).toHaveAttribute("title", command!.line);
  expect(await line.evaluate(el => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(400);
});

test("a delayed proposal survives Escape and ignores an unrelated status", async ({ page }) => {
  const inputs: unknown[] = [];
  const { promise: response, resolve } = (Promise as PromiseConstructor & { withResolvers<T>(): { promise: Promise<T>; resolve(value: T): void } }).withResolvers<unknown>();
  let status = runCommandFixtures["runcmd-passed"]!.status!;
  let reads = 0;
  const trigger = await mountMenu(page, "runcmd-menu", (name, input) => {
    if (name === "api.runCommandStatus") { reads++; return { ok: true, status }; }
    if (name === "api.proposeRunCommand") { inputs.push(input); return response; }
  });
  await expect(page.getByRole("status")).toContainText("unit passed");
  await trigger.click();
  const item = page.getByRole("menuitem", { name: /typecheck/ });
  await item.click();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(item).toBeDisabled();
  expect(inputs).toEqual([{ runId: runCommandId, commandId: "typecheck", expectedRevision: "run-command-fixture-revision", operationId: expect.stringMatching(/^[\da-f-]{36}$/) }]);
  const { operationId } = inputs[0] as { operationId: string };
  resolve({ ok: true, requestId: operationId });
  await expect(page.getByRole("status")).toContainText("Waiting for your approval in the sidebar.");
  await page.evaluate(() => Reflect.get(window, "emitRunChange")());
  await expect.poll(() => reads).toBe(2);
  await expect(page.getByRole("status")).toContainText("Waiting for your approval in the sidebar.");
  await trigger.click();
  await expect(item).toBeDisabled();
  status = { ...status, invocationId: operationId, state: "declined" };
  await page.evaluate(() => Reflect.get(window, "emitRunChange")());
  await expect(page.getByRole("alert")).toContainText("Command declined.");
  await expect(item).toBeEnabled();
  expect(inputs).toHaveLength(1);
});

test("a Board proposal reaches the sidebar with its selected snapshot", async ({ context }) => {
  let pending: { requestId: string; command: { name: string; line: string; scope: string | null; timeoutMinutes: number } } | null = null;
  await context.exposeBinding("__runCommandEnqueue", (_source, input, command) => { pending = { requestId: input.operationId, command }; });
  await context.exposeBinding("__commandsWorker", (_source, name, input) => {
    if (name === "api.pendingCommandRun") return pending && { name: pending.command.name, line: pending.command.line, scope: pending.command.scope, timeoutMinutes: pending.command.timeoutMinutes, requestId: pending.requestId, projectId: "project", token: "fixture", expiresAt: 9999999999999, cwd: "/fixtures/web/worktrees/R08D3B5E2", resultPath: null };
    if (name === "api.commandRunNow" && pending && input.requestId === pending.requestId && input.token === "fixture" && !input.approve) { pending = null; return { ok: true, declined: true }; }
    return { ok: false, code: "expired", error: "Approval expired." };
  });
  const board = await context.newPage();
  const sidebar = await context.newPage();
  await board.goto(pathToFileURL(`${process.cwd()}/dev/board-harness.html`).href + "?scenario=runcmd-pending-approval");
  await sidebar.goto(pathToFileURL(`${process.cwd()}/dev/panel-harness.html`).href + "?review=command&scenario=runcmd-pending-approval&run=runcmd-pending-approval");
  const operationId = randomUUID();
  const proposal = await board.evaluate((operationId) => window.orca.plugin.request("api.proposeRunCommand", { runId: "R08D3B5E2", commandId: "typecheck", expectedRevision: "run-command-fixture-revision", operationId }), operationId);
  expect(proposal).toEqual({ ok: true, requestId: operationId });
  const preview = await sidebar.evaluate(() => window.orca.plugin.request("api.pendingCommandRun", {}));
  expect(preview).toEqual({ requestId: operationId, projectId: "project", token: "fixture", expiresAt: 9999999999999, name: "typecheck", line: "npm run typecheck", scope: "development", timeoutMinutes: 5, cwd: "/fixtures/web/worktrees/R08D3B5E2", resultPath: null });
  const decision = await sidebar.evaluate((requestId) => window.orca.plugin.request("api.commandRunNow", { projectId: "project", requestId, token: "fixture", approve: false }), operationId);
  expect(decision).toEqual({ ok: true, declined: true });
  expect(await sidebar.evaluate(() => window.orca.plugin.request("api.pendingCommandRun", {}))).toBeNull();
});
