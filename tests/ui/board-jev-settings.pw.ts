import { expect, test, type Page } from "@playwright/test";
import { buildSync } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { jevScenarios, type JevScenario } from "../../dev/board-jev-fixtures";
import type { SettingsPatch } from "../../src/shared/board-settings";
import type { jevHost } from "./jev-setup";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll, openSidebar } from "./harness";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const panel = (page: Page) => page.locator(".bs-panel-content > section");
declare global {
  interface Window {
    __jevRequests: { name: string; input: { key?: string; model?: string; operationId?: string; patches?: SettingsPatch[] } }[];
    __releaseJevStatus(): void;
  }
}
const requests = (page: Page) => page.evaluate(() => window.__jevRequests);
const key = "test-key-not-real";
const setup = "Set up the API";
const model = "jev-latest";
const projectId = "web";
const sheet = (page: Page) => page.getByRole("dialog", { name: "Jev API connection" });
const active = ["decisions-connected", "decisions-table-modes", "decisions-threshold-saving", "decisions-save-fails", "decisions-models-error", "decisions-models-unavailable"];

async function bind(page: Page, scenario: JevScenario, verified: boolean, sidebar?: Page, board?: Page) {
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

async function sweep(page: Page) {
  const nav = page.getByRole("navigation", { name: "Settings sections" }).getByRole("button");
  const names = await nav.allTextContents();
  expect(names).toContain("Decisions");
  for (const name of names) {
    await nav.filter({ hasText: name }).click();
    const target = page.locator(".bs-panel-content");
    await expect(target.getByRole("heading", { name, exact: true }).first()).toBeVisible();
    await expect(target).not.toContainText(/Local model|Ubuntu|Approvals order|Injection screen/);
    if (name !== "Decisions") await expect(target).not.toContainText(/Jev/i);
    else await expect(target.getByText(/^Decisions are off/)).toBeVisible();
    await expectNoSideScroll(page);
  }
}

const sheetActions: Record<string, [string, string]> = {
  "decisions-sheet-key-refused": ["Save key", "Could not save the key. The key was rejected."],
  "decisions-sheet-test-fails": ["Test connection", "Connection test failed. The request timed out."],
  "decisions-sheet-tested": ["Test connection", "Connected · Jev answered"],
  "decisions-sheet-disconnect": ["Disconnect", "Confirm disconnect"],
  "decisions-sheet-refresh": ["Refresh models", "Models refreshed."],
  "decisions-sheet-refresh-refused": ["Refresh models", "Could not refresh models. Keychain access was denied."],
  "decisions-sheet-recover": ["Recover connection", "Connection recovered."],
  "decisions-sheet-recover-refused": ["Recover connection", "Could not recover the connection. The operation is still active."],
  "decisions-sheet-recover-stale": ["Recover connection", "Could not recover the connection. The connection changed. Review the current status."],
};
const expected: Record<string, string> = {
  "decisions-status-loading": "Checking connection…", "decisions-status-error": "Could not read the Jev connection",
  "decisions-status-unavailable": "Could not read the Jev connection", "decisions-key-rejected": "Key rejected",
  "decisions-needs-key": "No key saved", "decisions-connected-off": "Connected · off",
  "decisions-models-expired": "Model list expired", "decisions-models-missing": "No model list",
  "decisions-models-error": "Could not read the model list.", "decisions-models-unavailable": "The model list is unavailable.",
  "decisions-blocked-mutation": "A key change is unresolved.", "decisions-blocked-flight": "A connection check or refresh is unresolved.",
  "decisions-blocked-state": "Could not read the saved connection state.",
};

for (const scenario of jevScenarios) for (const theme of ["dark", "light"] as const) {
  test(`${scenario} ${theme}`, async ({ page }) => {
    const dialog = scenario.startsWith("decisions-sheet");
    const dashboard = dialog && scenario !== "decisions-sheet-setup-unavailable";
    const verified = dashboard && scenario !== "decisions-sheet-no-principal";
    const env = dashboard ? await bind(page, scenario, verified) : null;
    try {
      const errors = await openBoardPage(page, { scenario, theme, params: dashboard ? { jevDashboard: "1" } : undefined });
      const target = dialog ? sheet(page) : panel(page);
      if (dialog) {
        await button(page, setup).click();
        if (verified) {
          await expect(page.getByLabel("API key")).toHaveAttribute("type", "password");
          const action = sheetActions[scenario];
          if (action) {
            if (action[0] === "Save key") await page.getByLabel("API key").fill(key);
            await button(page, action[0]).click();
            await expect(target.getByText(action[1], { exact: true })).toBeVisible();
          }
          await expect(page.getByLabel("API key")).toHaveValue("");
          if (scenario !== "decisions-sheet-tested" && scenario !== "decisions-sheet-disconnect") await expect(target.getByRole("switch")).toBeDisabled();
        } else {
          await expect(target).toContainText("Setup unavailable: Orca does not yet verify the owner for this action.");
          await expect(target.locator("input, [role=switch]")).toHaveCount(0);
          await button(page, "Open Conductor sidebar").click();
          expect((await requests(page)).filter(r => /^api\.jev(?!Status|Models)/.test(r.name))).toEqual([]);
          expect((await requests(page)).filter(r => r.name === "api.openConductorPanel")).toHaveLength(1);
        }
        await expect(target).toContainText("Only the question and the listed fields leave this Mac.");
      } else if (scenario.startsWith("agents")) {
        await expect(target).toContainText(scenario === "agents-jev-line" ? /Jev makes this call first.*0\.80.*Otherwise/ : /This rule applies: Decisions/);
        if (scenario !== "agents-jev-line") await expect(target).not.toContainText("Jev");
      } else if (scenario.startsWith("uitest")) {
        await expect(target).toContainText("Evidence");
        await expect(target).not.toContainText(/Jev/i);
        await expect(target.getByRole("switch", { name: /read.*screenshots/i })).toHaveCount(0);
      } else {
        await expect(target.getByRole("rowheader")).toHaveCount(11);
        await expect(target).toContainText(expected[scenario] ?? (active.includes(scenario) ? "Connected · on" : "Decisions are off"));
        await expect(target.getByRole("columnheader")).toHaveText(active.includes(scenario)
          ? ["Decision point", "Asked when", "Decided by", "Mode", "Sure at", "Otherwise"] : ["Decision point", "Asked when", "Otherwise"]);
        if (scenario.startsWith("decisions-status-")) {
          await expect(target.getByRole("alert")).toHaveCount(scenario.endsWith("loading") ? 0 : 1);
          await expect(button(page, setup)).toHaveCount(0);
          await expect(target.getByText(/Jev/)).toHaveCount(scenario.endsWith("loading") ? 0 : 1);
        }
        if (scenario === "decisions-table-modes") {
          await expect(page.getByLabel("Stage exit Mode")).toHaveValue('"off"');
          await expect(button(page, "Increase threshold for Stage exit")).toHaveCount(0);
          await expect(page.getByLabel("Duplicate check Mode")).toHaveValue('"advise"');
          await expect(page.getByLabel("Plan advice Mode").locator("option")).toHaveText(["Off", "Advise"]);
        }
        if (scenario === "decisions-threshold-saving" || scenario === "decisions-save-fails") {
          await button(page, "Increase threshold for Inbox routing").click();
          await button(page, "Review changes").click();
          if (scenario === "decisions-save-fails") await expect(target).toContainText("This change was not saved.");
          else await expect(page.locator(".bs-bar")).toContainText("Waiting for your confirmation");
          expect((await requests(page)).filter(r => r.name === "api.settingsReview").map(r => r.input.patches)).toEqual([[{ path: ["decisions", "route", "threshold"], value: 0.9 }]]);
        }
      }
      for (const width of BOARD_WIDTHS) {
        await page.setViewportSize({ width, height: dialog ? 900 : 2700 });
        if (scenario.startsWith("settings-jev")) {
          await sweep(page);
          if (scenario.endsWith("rules")) await expect(page.getByLabel("Default model")).toHaveValue("rules");
        }
        await expectNoSideScroll(page);
        expect(await target.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
        if (!dialog && (scenario.startsWith("decisions-") || scenario.startsWith("settings-"))) {
          const link = button(page, "Settings › Agents →");
          expect(await link.evaluate(node => {
            const range = document.createRange();
            range.selectNodeContents(node);
            const label = range.getBoundingClientRect();
            const bounds = node.getBoundingClientRect();
            return range.getClientRects().length === 1 && label.top >= bounds.top && label.bottom <= bounds.bottom
              && label.left >= bounds.left && label.right <= bounds.right;
          })).toBe(true);
          if (width === 800) {
            const advice = target.getByRole("row").filter({ hasText: /Plan advice|Review verdict/ });
            await expect(advice.locator("td:last-child")).toHaveCount(2);
            expect(await advice.locator("td:last-child").evaluateAll(cells =>
              cells.every(cell => getComputedStyle(cell).borderInlineEndWidth === "0px"))).toBe(true);
          }
        }
        await expect(target).toMatchAriaSnapshot({ name: `jev/${scenario}-${width}.aria.yml` });
        await expectLook(page, target, `jev/${scenario}-${theme}-${dialog ? "sheet" : width}.png`);
      }
      if (dialog) {
        await page.keyboard.press("Escape"); await expect(button(page, setup)).toBeFocused();
        await button(page, setup).click(); await button(page, "Done").click(); await expect(button(page, setup)).toBeFocused();
      }
      if (scenario === "decisions-status-loading") {
        await page.evaluate(() => window.__releaseJevStatus());
        await expect(target).toContainText("Connected · on");
      }
      if (scenario === "decisions-status-error" || scenario === "decisions-status-unavailable" || scenario === "decisions-models-error") {
        await button(page, "Retry").click(); await expect(target).toContainText("Model list up to date");
      }
      expect(errors).toEqual([]);
    } finally { await env?.close(); }
  });
}

async function burst(page: Page) {
  await page.evaluate(() => {
    const frame = window as unknown as { __boardFixture: { changed(): void } };
    for (let i = 0; i < 50; i++) frame.__boardFixture.changed();
  });
}

test("unrelated run changes preserve live controls, the open connection dialog and keyboard focus", async ({ page, context }) => {
  const board = await context.newPage();
  const scenario = "decisions-connected";
  const env = await bind(page, scenario, false, undefined, board);
  const reads = async () => (await requests(board)).filter(call => call.name === "api.jevStatus").length;
  try {
    await openBoardPage(board, { scenario });
    const mode = board.getByLabel("Inbox routing Mode");
    await expect(mode).toHaveValue('"decide"');
    const original = await mode.elementHandle();
    await button(board, setup).click();
    const done = button(board, "Done");
    await done.focus();
    env.holdStatus();
    await burst(board);
    await expect.poll(reads).toBe(2);
    await expect(done).toBeFocused();
    expect(await original.evaluate(node => node.isConnected)).toBe(true);
    env.resumeStatus();
    await expect.poll(async () => (await requests(board)).filter(call => call.name === "api.jevModels").length).toBe(2);
    expect(await original.evaluate(node => node.isConnected)).toBe(true);
    await expect(done).toBeFocused();
    expect(await reads()).toBeLessThanOrEqual(3);
  } finally { await env.close(); }
});

test("blank keys never leave the field and unrelated changes preserve typing in the verified panel", async ({ page }) => {
  const scenario = "decisions-sheet";
  const env = await bind(page, scenario, true);
  try {
    await openBoardPage(page, { scenario, params: { jevDashboard: "1" } });
    await button(page, setup).click();
    const input = page.getByLabel("API key");
    for (const blank of ["", "   "]) {
      await input.fill(blank);
      await button(page, "Save key").click();
      await expect(input).toBeFocused();
      expect(await input.evaluate(node => node.matches(":invalid"))).toBe(true);
    }
    await input.fill(key);
    const original = await input.elementHandle();
    await burst(page);
    await expect.poll(async () => (await requests(page)).filter(call => call.name === "api.jevModels").length).toBe(2);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(key);
    expect(await original.evaluate(node => node.isConnected)).toBe(true);
    const calls = await requests(page);
    expect(calls.filter(call => call.name === "api.jevStatus").length).toBeLessThanOrEqual(3);
    expect(calls.filter(call => call.name === "api.jevSetKey")).toEqual([]);
  } finally { await env.close(); }
});

for (const reason of ["expired", "failed"] as const) test(`a ${reason} proof allows disable but never re-enable`, async ({ page, context }) => {
  const board = await context.newPage();
  const sidebar = await context.newPage();
  const scenario = "decisions-connected";
  const env = await bind(page, scenario, true, sidebar, board);
  try {
    env.host.lapse(reason);
    await openSidebar(sidebar, { params: { review: "settings" }, clock: null });
    await openBoardPage(board, { scenario });
    await openBoardPage(page, { scenario, params: { jevDashboard: "1" } });
    await button(page, setup).click();
    const toggle = sheet(page).getByRole("switch");
    await expect(toggle).toBeChecked();
    await expect(toggle).toBeEnabled();
    await toggle.click();
    const review = sidebar.getByRole("region", { name: "Review settings change" });
    await expect(review).toContainText("Off");
    await review.getByRole("button", { name: "Confirm save" }).click();
    await expect(toggle).not.toBeChecked();
    await expect(toggle).toBeDisabled();
    expect(await env.host.review.settings()).toMatchObject({ settings: { jev: { enabled: false, model: "jev-1.14.0" } } });
  } finally { await env.close(); }
});

test("verified dashboard distinguishes key failures and a missing Activity event from a failed action", async ({ page }) => {
  const scenario = "decisions-sheet";
  const env = await bind(page, scenario, true);
  try {
    await openBoardPage(page, { scenario, params: { jevDashboard: "1" } });
    await button(page, setup).click();
    for (const [reply, message] of [
      [{ result: { kind: "denied" } }, "Keychain access was denied."],
      [{ result: { kind: "unavailable" } }, "The keychain is unavailable."],
      [{ result: { kind: "abandoned" } }, "The operation was abandoned."],
      [{ result: { kind: "busy" } }, "Another operation is in progress."],
      [{ result: { kind: "stopping" } }, "The worker is stopping."],
      [{ result: { kind: "state-unreadable" } }, "The connection state could not be read."],
      [{ result: { kind: "id-used" } }, "This request was already used."],
      [{ result: { kind: "uncertain" } }, "The outcome is uncertain."],
      [{ result: { kind: "nothing-to-recover" } }, "There is no unresolved operation."],
    ] as const) {
      env.host.replyOnce(reply);
      await page.getByLabel("API key").fill(key);
      await button(page, "Save key").click();
      await expect(sheet(page).getByRole("alert")).toContainText(`Could not save the key. ${message}`);
      await expect(page.getByLabel("API key")).toHaveValue("");
    }
    env.host.replyOnce({ result: { kind: "saved" }, eventFailed: true });
    await page.getByLabel("API key").fill(key);
    await button(page, "Save key").click();
    await expect(sheet(page).getByText("Key saved.", { exact: true })).toBeVisible();
    await expect(sheet(page).getByRole("alert")).toHaveText("The action finished, but its Activity event could not be saved.");
  } finally { await env.close(); }
});

test("neither installed surface can invoke any setup action", async ({ page }) => {
  const env = await bind(page, "decisions-sheet-setup-unavailable", false);
  try {
    for (const surface of ["board", "dashboard"] as const) {
      for (const [action, extras] of Object.entries({ jevSetKey: { key }, jevRefreshModels: {}, jevTest: { model },
        jevDisconnect: {}, jevRecover: { generation: crypto.randomUUID() } })) {
        const input = { projectId, operationId: crypto.randomUUID(), ...extras };
        expect(await env.host.request(`api.${action}`, input, surface)).toMatchObject({
          ok: false, code: surface === "board" ? "GRANT_WRONG_SURFACE" : "GRANT_FORBIDDEN",
        });
      }
    }
  } finally { await env.close(); }
});

test("verified dashboard tests the confirmed model and enables decisions only after review", async ({ page, context }) => {
  const board = await context.newPage();
  const sidebar = await context.newPage();
  const scenario = "decisions-sheet";
  const env = await bind(page, scenario, true, sidebar, board);
  const leaks: string[] = [];
  for (const frame of [page, sidebar, board]) {
    frame.on("console", event => { if (event.text().includes(key)) leaks.push("console"); });
    frame.on("pageerror", error => { if (error.message.includes(key)) leaks.push("page error"); });
    frame.on("request", request => { if (request.url().includes(key) || request.postData()?.includes(key)) leaks.push("network"); });
  }
  const review = sidebar.getByRole("region", { name: "Review settings change" });
  const confirm = () => review.getByRole("button", { name: "Confirm save" }).click();
  const current = async () => {
    const view = await env.host.review.settings();
    if (!view.ok) throw new Error(view.error.message);
    return view.settings;
  };
  try {
    await openSidebar(sidebar, { params: { review: "settings" }, clock: null });
    await openBoardPage(board, { scenario });
    await openBoardPage(page, { scenario, params: { jevDashboard: "1" } });
    await button(page, setup).click();
    const enable = page.getByRole("switch", { name: "Use Jev for decisions" });
    await expect(enable).toBeDisabled();
    await page.getByLabel("API key").fill(key);
    await button(page, "Save key").click();
    await expect(sheet(page).getByText("Key saved.", { exact: true })).toBeVisible();
    await expect(page.getByLabel("API key")).toHaveValue("");
    await button(page, "Refresh models").click();
    await page.getByLabel("Default model").selectOption(model);
    await expect(review).toContainText(model);
    expect((await current()).jev?.model).toBeUndefined();
    await expect(button(page, "Test connection")).toBeDisabled();
    await confirm();
    await expect(page.getByLabel("Default model")).toHaveValue(model);
    await expect(enable).toBeDisabled();
    await button(page, "Test connection").click();
    await expect(enable).toBeEnabled();
    await enable.click();
    await expect(review).toBeVisible();
    await expect(panel(board)).toContainText("Decisions are off");
    expect((await current()).jev?.enabled).not.toBe(true);
    env.holdSettings();
    await confirm();
    await expect(enable).toBeChecked();
    await expect(panel(board)).toContainText("Checking connection");
    await expect(panel(board).getByRole("columnheader", { name: "Mode" })).toHaveCount(0);
    env.resumeSettings();
    await expect(panel(board)).toContainText("Connected · on");
    // Settings reads coalesce changed events independently of the connection read.
    await expect(board.getByLabel("Inbox routing Mode")).toHaveValue('"decide"');
    const stuck = board.getByLabel("Stuck or out of credits Mode");
    await stuck.selectOption({ label: "Decide when sure" });
    await button(board, "Decrease threshold for Stuck or out of credits").click();
    await button(board, "Review changes").click();
    await expect(review).toBeVisible();
    expect((await current()).decisions.stuck).toEqual({ mode: "off" });
    await confirm();
    await expect(board.locator(".bs-bar")).toContainText("Saved");
    expect((await current()).decisions.stuck).toEqual({ mode: "decide", threshold: 0.8 });
    await button(board, "Agents").click();
    await expect(panel(board)).toContainText(/Jev makes this call first.*0\.80/);
    await button(page, "Disconnect").click();
    await expect(panel(board)).toContainText("Jev makes this call first");
    await button(page, "Confirm disconnect").click();
    await expect(sheet(page).getByText("Disconnected.", { exact: true })).toBeVisible();
    await expect(panel(board)).toContainText("This rule applies: Decisions");
    await sweep(board);
    const calls = await requests(page);
    expect(calls.filter(r => r.input.key).map(r => r.input.key)).toEqual([key]);
    expect(calls.filter(r => r.name === "api.jevTest").map(r => r.input.model)).toEqual([model]);
    const operations = calls.flatMap(r => r.input.operationId ? [r.input.operationId] : []);
    expect(new Set(operations).size).toBe(4);
    expect(leaks).toEqual([]);
    for (const frame of [page, sidebar, board]) {
      const retained = await frame.evaluate(value => {
        const rendered = document.getElementById("root") ?? document.body;
        // The inline fake host script contains a literal guard against real keys, not frame state.
        const other = window.__jevRequests?.filter(r => r.name !== "api.jevSetKey");
        return JSON.stringify([location.href, localStorage, sessionStorage, window.__boardRequests, other,
          rendered.innerText, Array.from(rendered.querySelectorAll("*:not(script)"), el => [...el.attributes].map(a => a.value)),
          Array.from(rendered.querySelectorAll("input"), el => el.value)]).includes(value);
      }, key);
      expect(retained).toBe(false);
    }
    expect((await requests(board)).filter(r => r.name === "api.settingsReview").map(r => r.input.patches)).toEqual([
      [{ path: ["jev", "model"], value: model }], [{ path: ["jev", "enabled"], value: true }],
      [{ path: ["decisions", "stuck", "mode"], value: "decide" }, { path: ["decisions", "stuck", "threshold"], value: 0.8 }],
    ]);
  } finally { await env.close(); }
});

test("mode-only saves keep missing fields absent and a delayed connection read hides conflicting controls", async ({ page, context }) => {
  const board = await context.newPage();
  const sidebar = await context.newPage();
  const scenario = "decisions-connected";
  const env = await bind(page, scenario, false, sidebar, board);
  const confirm = sidebar.getByRole("region", { name: "Review settings change" }).getByRole("button", { name: "Confirm save" });
  try {
    await openSidebar(sidebar, { params: { review: "settings" }, clock: null });
    await openBoardPage(board, { scenario });
    const mode = board.getByLabel("Stuck or out of credits Mode");
    await mode.selectOption({ label: "Advise" });
    await button(board, "Review changes").click();
    await confirm.click();
    await expect(board.locator(".bs-bar")).toContainText("Saved.");
    await expect(mode).toHaveValue('"advise"');
    const saved = await env.host.review.settings();
    if (!saved.ok) throw new Error(saved.error.message);
    expect(saved.settings.decisions).toEqual({ stuck: { mode: "advise" } });
    await expect(panel(board)).toContainText("The Agents policy decides first");
    await board.getByLabel("Default model").selectOption("rules");
    await button(board, "Review changes").click();
    env.holdStatus();
    await confirm.click();
    await expect(board.locator(".bs-bar")).toContainText("Saved.");
    await expect(panel(board)).toContainText("Checking connection");
    await expect(mode).toHaveCount(0);
    expect(await env.host.review.settings()).toMatchObject({ settings: { jev: { enabled: true, model: "rules" } } });
    env.resumeStatus();
    await expect(panel(board)).toContainText("Decisions are off");
    await expect(board.getByLabel("Default model")).toHaveValue("rules");
    await expect(mode).toHaveCount(0);
  } finally { await env.close(); }
});

test("model replacement visibly includes disable and stale confirmation cannot apply either patch", async ({ page, context }) => {
  const board = await context.newPage();
  const sidebar = await context.newPage();
  const scenario = "decisions-connected";
  const env = await bind(page, scenario, false, sidebar, board);
  try {
    await openSidebar(sidebar, { params: { review: "settings" }, clock: null });
    await openBoardPage(board, { scenario });
    await board.getByLabel("Default model").selectOption(model);
    await button(board, "Review changes").click();
    const review = sidebar.getByRole("region", { name: "Review settings change" });
    await expect(review).toContainText(model);
    await expect(review).toContainText("Off");
    await env.host.review.changeLabel("out-of-date");
    await review.getByRole("button", { name: "Confirm save" }).click();
    await expect(panel(board)).toContainText("This change was not saved.");
    expect(await env.host.review.settings()).toMatchObject({ settings: { jev: { enabled: true, model: "jev-1.14.0" } } });
  } finally { await env.close(); }
});
