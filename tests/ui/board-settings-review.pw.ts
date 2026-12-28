import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { openBoardPage, BOARD_WIDTHS } from "./board-harness";
import { expectLook, expectNoSideScroll, openSidebar, SIDEBAR_WIDTHS } from "./harness";
import { multiline } from "../../dev/board-commands-fixtures";
import { wrapLine } from "../../src/shared/command-block";
import { setup, setupCommands } from "./settings-review-setup";

const section = (page: Page, name: string) => page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: new RegExp(`^${name}(?: Unsaved changes)?$`) });

for (const action of ["Confirm save", "Decline", "Cancel"] as const) test(`Settings review: ${action}`, async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setup(page, sidebar);
  try {
    await section(page, "Intake").click();
    const label = page.getByRole("textbox", { name: "Label", exact: true });
    await label.fill("ready");
    if (action === "Confirm save") await expectLook(page, page.getByRole("region", { name: "Settings", exact: true }), "settings-editing.png");
    await page.getByRole("button", { name: "Review changes" }).click();
    await expect(page.getByText("Waiting for your confirmation in the Conductor sidebar.")).toBeVisible();
    await expect(label).toBeDisabled();
    const card = sidebar.getByRole("region", { name: "Review settings change" });
    await expect(card).toContainText("ready");
    await expect(card.getByText("web · .conductor/factory.json", { exact: true })).toHaveAttribute("title", env.root);
    if (action === "Confirm save") {
      await expectLook(page, page.getByRole("region", { name: "Settings", exact: true }), "settings-waiting.png");
      if (process.platform === "darwin") await expect(card).toHaveScreenshot("settings-sidebar-review.png", { mask: [card.locator("header span"), card.locator(".small.muted")] });
    }
    await page.getByRole("button", { name: "Open Conductor sidebar" }).click();
    expect(env.sidebarOpened).toBe(1);
    if (action === "Cancel") await page.getByRole("button", { name: "Cancel", exact: true }).click();
    else await card.getByRole("button", { name: action }).click();
    await expect(card).toHaveCount(0);
    if (action === "Confirm save") {
      await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
      expect(JSON.parse(await readFile(join(env.root, ".conductor/factory.json"), "utf8")).intake.github.label).toBe("ready");
    } else {
      await expect(page.locator(".bs-bar").getByRole("status")).toHaveText(action === "Decline"
        ? "1 change not saved. You declined in the sidebar. Nothing was saved."
        : "1 change not saved. Review cancelled. Nothing was saved.");
      await expect(label).toHaveValue("ready");
      const saved = await env.host.settings();
      expect(saved.ok && saved.source).toBe("defaults");
    }
  } finally { await env.close(); await sidebar.close(); }
});

const commandEditor = (page: Page) => page.getByRole("complementary", { name: "Command editor" });
const reviewCommand = (page: Page) => page.getByRole("region", { name: "Run this command?" });
const savedCommands = async (file: string) => JSON.parse(await readFile(file, "utf8")).commands;

async function openUnit(page: Page) {
  await section(page, "Commands").click();
  await page.getByRole("button", { name: /^Unit tests Terminal/ }).click();
}

test("pending command preview stops retrying after sidebar unmount", async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar);
  try {
    let reads = 0;
    await sidebar.exposeFunction("countPreviewRead", () => { reads++; });
    await sidebar.evaluate(() => {
      const bridge = window as unknown as { orca: { plugin: { request(name: string, ...args: unknown[]): Promise<unknown> } }; countPreviewRead(): Promise<void> };
      const plugin = bridge.orca.plugin;
      const request = plugin.request.bind(plugin);
      plugin.request = async (name: string, ...args: unknown[]) => {
        if (name === "api.pendingCommandRun") {
          await bridge.countPreviewRead();
          return { ok: false, error: { code: "busy", message: "Command state is busy. Try again." } };
        }
        return request(name, ...args);
      };
      window.dispatchEvent(new Event("focus"));
    });
    await expect.poll(() => reads).toBeGreaterThan(0);
    await sidebar.goto("about:blank");
    const atUnmount = reads;
    await sidebar.waitForTimeout(1000);
    expect(reads).toBe(atUnmount);
  } finally { await env.close(); }
});

for (const overlapping of [false, true]) test(`new command waits for the saved settings refresh${overlapping ? " with an older read in flight" : ""}`, async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar);
  try {
    await openUnit(page);
    const editor = commandEditor(page);
    await editor.getByRole("textbox", { name: "Command", exact: true }).fill("exit 5");
    await editor.getByRole("button", { name: "Save", exact: true }).click();
    const review = sidebar.getByRole("region", { name: "Review settings change" });
    await expect(review).toBeVisible();
    await page.evaluate(() => {
      const plugin = (window as unknown as { orca: { plugin: { request(name: string, ...args: unknown[]): Promise<unknown> } } }).orca.plugin;
      const request = plugin.request.bind(plugin);
      plugin.request = async (name: string, ...args: unknown[]) => {
        const value = await request(name, ...args);
        if (name === "api.commands") await new Promise(resolve => setTimeout(resolve, 1500));
        return value;
      };
    });
    if (overlapping) {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      await page.waitForTimeout(700);
    }
    await review.getByRole("button", { name: "Confirm save" }).click();
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
    const create = page.getByRole("button", { name: "+ New command" });
    await expect(create).toBeDisabled();
    await expect(create).toBeEnabled();
    await create.click();
    await editor.getByRole("textbox", { name: "Name", exact: true }).fill("Build quick");
    await editor.getByRole("textbox", { name: "Command", exact: true }).fill("exit 0");
    await expect(editor.getByRole("button", { name: "Save", exact: true })).toBeEnabled();
    await expect(page.getByText("The settings changed. Reload to review the latest version.")).toHaveCount(0);
  } finally { await env.close(); }
});

test("Commands settings mutations only persist after real sidebar confirmation", async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar);
  const { host } = env;
  try {
    await openUnit(page);
    const editor = commandEditor(page);
    const card = sidebar.getByRole("region", { name: "Review settings change" });
    const save = editor.getByRole("button", { name: "Save", exact: true });
    const line = editor.getByRole("textbox", { name: "Command", exact: true });
    const edited = "  printf '%s\\n' \"edited 'two'\"\n  npm run edit  \n";
    const original = await readFile(host.file, "utf8");
    await line.fill(edited);
    await save.click();
    await expect(card).toBeVisible();
    const reviewedLine = card.locator(".stack").filter({ has: sidebar.getByText("Commands › Command", { exact: true }) });
    expect(await card.innerText()).not.toContain("Jev");
    await expect(reviewedLine.locator(".mono .muted")).toHaveJSProperty("textContent", multiline);
    await expect(reviewedLine.locator(".mono strong")).toHaveJSProperty("textContent", edited);
    await expect(card).toMatchAriaSnapshot({ name: "f20-owner-settings-review.aria.yml" });
    await expectLook(sidebar, card, "f20-owner-settings-review-dark.png");
    await expectNoSideScroll(sidebar);
    expect(await readFile(host.file, "utf8")).toBe(original);
    await page.getByRole("button", { name: "Open Conductor sidebar" }).click();
    expect(host.opened).toBe(1);
    await card.getByRole("button", { name: "Decline" }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: /declined/i })).toBeVisible();
    await expect(line).toHaveValue(edited);
    expect(await readFile(host.file, "utf8")).toBe(original);

    await save.click();
    await expect(card).toBeVisible();
    await page.getByRole("button", { name: "Cancel request" }).click();
    await expect(card).toHaveCount(0);
    await expect(page.getByRole("alert").filter({ hasText: /cancelled/i })).toBeVisible();
    expect(await readFile(host.file, "utf8")).toBe(original);

    await save.click();
    await expect(card).toBeVisible();
    await host.updateLine("exit 91");
    const external = await readFile(host.file, "utf8");
    await card.getByRole("button", { name: "Confirm save" }).click();
    await expect(page.getByRole("button", { name: "Reload", exact: true })).toBeVisible();
    await expect(line).toHaveValue(edited);
    expect(await readFile(host.file, "utf8")).toBe(external);
    await page.getByRole("button", { name: "Reload", exact: true }).click();
    await expect(line).toHaveValue("exit 91");

    await line.fill(edited);
    await save.click();
    await card.getByRole("button", { name: "Confirm save" }).click();
    await expect(page.getByText("Saved.", { exact: true })).toBeVisible();
    expect(await savedCommands(host.file)).toContainEqual({ id: "unit", name: "Unit tests", line: edited,
      timeoutMinutes: 10, scope: null, judge: "exit-then-jev" });

    await page.getByRole("button", { name: "+ New command" }).click();
    await editor.getByRole("textbox", { name: "Name", exact: true }).fill("  Build quick  ");
    await line.fill("exit 0");
    await save.click();
    await expect(card).toContainText("Build quick");
    expect((await savedCommands(host.file)).map((row: { id: string }) => row.id)).not.toContain("build-quick");
    await card.getByRole("button", { name: "Confirm save" }).click();
    await expect(page.getByRole("button", { name: /^Build quick Terminal/ })).toHaveAttribute("aria-current", "true");
    expect(await savedCommands(host.file)).toContainEqual({ id: "build-quick", name: "Build quick", line: "exit 0", timeoutMinutes: 10, scope: null });

    await editor.getByRole("button", { name: "Remove", exact: true }).click();
    await expect(card).toContainText("Build quick");
    expect((await savedCommands(host.file)).map((row: { id: string }) => row.id)).toContain("build-quick");
    await card.getByRole("button", { name: "Confirm save" }).click();
    await expect(page.getByRole("button", { name: /^Build quick Terminal/ })).toHaveCount(0);
    expect((await savedCommands(host.file)).map((row: { id: string }) => row.id)).toEqual(["unit", "file-check"]);
    expect(host.terminal).toEqual([]);
    expect(env.errors).toEqual([]);
    expect(env.sidebarErrors).toEqual([]);
  } finally { await env.close(); await sidebar.close(); }
});

test("Commands Run now presents the exact authorized command and reports only the measured outcome", async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar, { width: 800, sidebarWidth: 400, theme: "light" });
  const { host } = env;
  try {
    await openUnit(page);
    const run = commandEditor(page).getByRole("button", { name: /Run now/ });
    await run.click();
    const card = reviewCommand(sidebar);
    await expect(page.getByText("Waiting for confirmation in the Conductor sidebar.", { exact: true })).toBeVisible();
    await expect(card.locator("pre")).toHaveJSProperty("textContent", multiline);
    await expect(card).toContainText("Project: web");
    await expect(card).toContainText("Scope: Factory · 10 min");
    await expect(card).toContainText("Exit code decides");
    const cwd = card.getByText(host.root, { exact: true });
    await expect(cwd).toBeVisible();
    await expect(card).not.toContainText("Jev");
    await expectNoSideScroll(sidebar);
    await expectNoSideScroll(page);
    if (process.platform === "darwin") await expect(card).toHaveScreenshot("f20-owner-launch-preview-light.png", { mask: [cwd, card.locator("header span")] });
    expect(host.terminal).toEqual([]);
    const preview = host.preview;
    if (!preview) throw new Error("Missing worker preview.");
    expect(preview).toMatchObject({ cwd: host.root, line: multiline, resultPath: null });
    await expect(host.request("api.commandRunNow", {
      projectId: preview.projectId, requestId: preview.requestId, token: preview.token, approve: true,
    }, "board")).resolves.toMatchObject({ ok: false, code: "GRANT_WRONG_SURFACE" });
    await card.getByRole("button", { name: "Run command" }).click();
    await expect(sidebar.getByText("Command accepted. Check the Board for the result.")).toBeVisible();
    await expect(commandEditor(page).getByText("running…", { exact: true })).toBeVisible();
    expect(host.terminal).toHaveLength(1);
    await expect(host.request("api.commandRunNow", {
      projectId: preview.projectId, requestId: preview.requestId, token: preview.token, approve: true,
    }, "sidebar")).resolves.toMatchObject({ ok: false });
    expect(host.terminal).toHaveLength(1);
    await commandEditor(page).getByRole("button", { name: "Close the command" }).click();
    env.setTime(9);
    const handle = await host.complete(0);
    expect(host.terminal).toEqual([{ path: host.root, line: wrapLine(multiline, handle.token), title: "Unit tests" }]);
    await expect(page.getByRole("status").filter({ hasText: "passed · exit 0 · 9s" })).toBeVisible();
    await page.getByRole("button", { name: /^Unit tests Terminal/ }).click();
    await expect(commandEditor(page)).toContainText("passed · exit 0 · 9s");
    expect((await host.events()).filter(row => row.kind === "command").map(row => row.action).sort()).toEqual(["finished", "started"]);
    expect(host.requests.filter(entry => entry.name === "api.commandRunNow" && entry.via === "sidebar")).toHaveLength(2);
    expect(env.errors).toEqual([]);
    expect(env.sidebarErrors).toEqual([]);
  } finally { await env.close(); await sidebar.close(); }
});

test("Commands Run now distinguishes decline, stale confirmation and a host that cannot start", async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar);
  const { host } = env;
  try {
    await openUnit(page);
    const run = commandEditor(page).getByRole("button", { name: /Run now/ });
    const card = reviewCommand(sidebar);
    await run.click();
    await card.getByRole("button", { name: "Decline" }).click();
    await expect(sidebar.getByText("Command declined.", { exact: true })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "Command not started: declined." })).toBeVisible();
    expect(host.terminal).toEqual([]);

    await run.click();
    await expect(card).toBeVisible();
    await host.updateLine("exit 47");
    await card.getByRole("button", { name: "Run command" }).click();
    await expect(sidebar.getByRole("alert").filter({ hasText: /settings changed/i })).toBeVisible();
    await expect(page.getByRole("alert").filter({ hasText: "Command not started: stale." })).toBeVisible();
    await expect(commandEditor(page).getByRole("textbox", { name: "Command", exact: true })).toHaveValue("exit 47");
    expect(host.terminal).toEqual([]);

    host.refuseNextLaunch();
    await run.click();
    await expect(card.locator("pre")).toHaveText("exit 47");
    await card.getByRole("button", { name: "Run command" }).click();
    await expect(page.getByRole("status").filter({ hasText: "could not start" })).toContainText("The Orca CLI could not start the command terminal.");
    expect(host.terminal).toHaveLength(1);
    expect(env.errors).toEqual([]);
    expect(env.sidebarErrors).toEqual([]);
  } finally { await env.close(); await sidebar.close(); }
});

test("Commands prevents a real named workstream dependency from being stranded", async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar, { width: 1100, used: true });
  const { host } = env;
  try {
    await openUnit(page);
    const editor = commandEditor(page);
    const remove = editor.getByRole("button", { name: "Remove", exact: true });
    const original = await readFile(host.file, "utf8");
    await expect(editor.getByRole("button", { name: "Development › Tests pass?" })).toBeVisible();
    await expect(page.getByRole("button", { name: /^Unit tests Terminal/ })).toContainText("Used by 1");
    await expect(remove).toBeDisabled();
    await expect(editor).toContainText("In use in 1 place, so it cannot be removed. Change that first.");
    await expect(host.request("api.settingsReview", await host.removalProposal("unit"), "board"))
      .resolves.toMatchObject({ ok: false, error: { code: "in_use" } });
    await expect(sidebar.getByRole("region", { name: "Review settings change" })).toHaveCount(0);
    expect(await readFile(host.file, "utf8")).toBe(original);
    expect(host.terminal).toEqual([]);
    await expectNoSideScroll(page);
    expect(env.errors).toEqual([]);
  } finally { await env.close(); await sidebar.close(); }
});

test("Commands displays an interrupted guarded launch without offering a retry or removal", async ({ page, context }) => {
  test.setTimeout(60_000);
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar);
  const { host } = env;
  try {
    await openUnit(page);
    const editor = commandEditor(page);
    const run = editor.getByRole("button", { name: /Run now/ });
    const remove = editor.getByRole("button", { name: "Remove", exact: true });
    const card = reviewCommand(sidebar);
    await expect(remove).toBeEnabled();
    host.loseNextLaunchResponse();
    await run.click();
    await expect(card).toBeVisible();
    const preview = host.preview;
    if (!preview) throw new Error("Missing worker preview.");
    await card.getByRole("button", { name: "Run command" }).click();
    await expect(sidebar.getByText("Command accepted. Check the Board for the result.")).toBeVisible();

    async function expectGuarded() {
      const listRow = page.getByRole("button", { name: /Unit tests.*interrupted/ });
      await expect(listRow).toBeVisible();
      await expect(listRow).not.toContainText("running…");
      await expect(editor.getByText("interrupted", { exact: true })).toBeVisible();
      await expect(editor.getByRole("status")).toHaveText("The command may still be running. Its outcome is unknown. Run now, workstream commands, stage exits and role starts cannot run it again. You cannot remove it.");
      await expect(editor).not.toContainText("running…");
      await expect(run).toBeDisabled();
      await expect(remove).toBeDisabled();
    }
    await expectGuarded();
    await host.restartCommandHandlers();
    await page.reload();
    await openUnit(page);
    await expectGuarded();
    await expect(host.request("api.requestCommandRun", await host.runProposal("unit"), "board")).resolves
      .toMatchObject({ ok: false, error: { code: "already-running" } });
    await expect(host.request("api.commandRunNow", {
      projectId: preview.projectId, requestId: preview.requestId, token: preview.token, approve: true,
    }, "sidebar")).resolves.toMatchObject({ ok: false });
    expect(host.terminal).toHaveLength(1);
    expect(env.errors).toEqual([]);
    expect(env.sidebarErrors).toEqual([]);
  } finally { await env.close(); await sidebar.close(); }
});

test("Commands directs a lost request to Settings without suggesting another launch", async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar);
  try {
    await openUnit(page);
    await commandEditor(page).getByRole("button", { name: /Run now/ }).click();
    await expect(reviewCommand(sidebar)).toBeVisible();
    await env.host.restartCommandHandlers();
    await expect(page.getByRole("alert")).toHaveText("This request is no longer available. Check the command’s status in Settings.");
    expect(env.host.terminal).toEqual([]);
  } finally { await env.close(); await sidebar.close(); }
});

for (const reason of ["expired", "unauthorized"] as const) test(`Commands cannot confirm or replay a preview after ${reason}`, async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar);
  const { host } = env;
  try {
    await openUnit(page);
    const run = commandEditor(page).getByRole("button", { name: /Run now/ });
    await run.click();
    const card = reviewCommand(sidebar);
    await expect(card).toBeVisible();
    const preview = host.preview;
    if (!preview) throw new Error("Missing worker preview.");
    const answer = { projectId: preview.projectId, requestId: preview.requestId, token: preview.token, approve: true };
    if (reason === "expired") {
      env.setTime(61);
      await card.getByRole("button", { name: "Run command" }).click();
      await expect(sidebar.getByRole("alert").filter({ hasText: /expired/i })).toBeVisible();
    } else {
      host.trust(false);
      await sidebar.evaluate(() => window.dispatchEvent(new Event("focus")));
      await expect(card).toHaveCount(0);
    }
    await expect(page.getByRole("alert").filter({ hasText: `Command not started: ${reason}.` })).toBeVisible();
    await expect(host.request("api.commandRunNow", answer, "sidebar")).resolves.toMatchObject({ ok: false });
    expect(host.terminal).toEqual([]);
    expect((await host.events()).filter(row => row.kind === "command")).toEqual([]);
    if (reason === "unauthorized") {
      await expect(run).toBeDisabled();
      await expect(commandEditor(page)).toContainText("Run now is unavailable because Orca cannot verify launch authority on this installation.");
    }
    expect(env.errors).toEqual([]);
    expect(env.sidebarErrors).toEqual([]);
  } finally { await env.close(); await sidebar.close(); }
});

test("Commands report an already-pending review without replacing either kind of proposal", async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar);
  const { host } = env;
  try {
    await openUnit(page);
    const editor = commandEditor(page);
    const line = editor.getByRole("textbox", { name: "Command", exact: true });
    const save = editor.getByRole("button", { name: "Save", exact: true });
    const original = await readFile(host.file, "utf8");
    const proposal = await host.runProposal("unit");
    await expect(host.request("api.requestCommandRun", proposal, "another-board")).resolves.toMatchObject({ requestId: expect.any(String) });
    await expect(reviewCommand(sidebar)).toBeVisible();
    await line.fill("exit 66");
    await save.click();
    await expect(page.getByRole("alert")).toHaveText("Review the pending change in the Conductor sidebar first.");
    await expect(reviewCommand(sidebar)).toBeVisible();
    expect(await readFile(host.file, "utf8")).toBe(original);
    await reviewCommand(sidebar).getByRole("button", { name: "Decline" }).click();
    await expect(reviewCommand(sidebar)).toHaveCount(0);

    const change = sidebar.getByRole("region", { name: "Review settings change" });
    await save.click();
    await expect(change).toContainText("exit 66");
    await expect(host.request("api.requestCommandRun", proposal, "another-board"))
      .resolves.toMatchObject({ ok: false, error: { code: "already-pending" } });
    await expect(change).toBeVisible();
    await page.getByRole("button", { name: "Cancel request" }).click();
    await expect(change).toHaveCount(0);
    expect(host.terminal).toEqual([]);
    expect(await readFile(host.file, "utf8")).toBe(original);
    expect(env.errors).toEqual([]);
    expect(env.sidebarErrors).toEqual([]);
  } finally { await env.close(); await sidebar.close(); }
});

test("Commands sidebar shows the worker-resolved private file before launch", async ({ page, context }) => {
  test.setTimeout(60_000);
  const sidebar = await context.newPage();
  const env = await setupCommands(page, sidebar, { fileRuntime: true, sidebarWidth: 400 });
  const { host } = env;
  try {
    await section(page, "Commands").click();
    await page.getByRole("button", { name: /^File check Terminal/ }).click();
    await commandEditor(page).getByRole("button", { name: /Run now/ }).click();
    const card = reviewCommand(sidebar);
    await expect(card).toContainText("The result file decides");
    await expect(card).toContainText("CONDUCTOR_RESULT_FILE");
    const preview = host.preview;
    if (!preview?.resultPath) throw new Error("Missing worker-selected result path.");
    expect(preview.resultPath.startsWith(host.namespace + "/")).toBe(true);
    expect(preview.resultPath.startsWith(host.root + "/")).toBe(false);
    expect(preview.resultPath.endsWith("/result.json")).toBe(true);
    const path = card.getByText(preview.resultPath, { exact: true });
    await expect(path).toBeVisible();
    await expectNoSideScroll(sidebar);
    if (process.platform === "darwin") await expect(card).toHaveScreenshot("f20-owner-file-preview-dark.png", {
      mask: [path, card.getByText(host.root, { exact: true }), card.locator("header span")],
    });
    await card.getByRole("button", { name: "Decline" }).click();
    await expect(sidebar.getByText("Command declined.", { exact: true })).toBeVisible();
    expect(host.terminal).toEqual([]);
    expect(env.errors).toEqual([]);
    expect(env.sidebarErrors).toEqual([]);
  } finally { await env.close(); await sidebar.close(); }
});

for (const width of SIDEBAR_WIDTHS) for (const theme of ["dark", "light"] as const) {
  test(`Commands launch preview remains readable at ${width}px in ${theme}`, async ({ page }) => {
    await openSidebar(page, { width, theme, params: { review: "command", file: "1" } });
    const card = reviewCommand(page);
    await expect(card).toContainText("The result file decides");
    await expect(card).toContainText("CONDUCTOR_RESULT_FILE");
    await expect(card.getByText("/fixtures/private/preview/result.json", { exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "Run command" })).toBeEnabled();
    await expect(card).toMatchAriaSnapshot({ name: "f20-owner-preview-file-fixture.aria.yml" });
    await expectLook(page, card, `f20-owner-preview-file-fixture-${width}-${theme}.png`);
    await expectNoSideScroll(page);
  });
}

test("confirmed intake changes refresh the board strip", async ({ page, context }) => {
  const sidebar = await context.newPage();
  const env = await setup(page, sidebar);
  try {
    await section(page, "Intake").click();
    await page.getByRole("switch", { name: "Manual requests" }).click();
    await page.getByRole("button", { name: "Review changes" }).click();
    await sidebar.getByRole("region", { name: "Review settings change" }).getByRole("button", { name: "Confirm save" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
    await page.getByRole("button", { name: "Overview", exact: true }).click();
    await expect(page.locator(".fb-strip")).not.toContainText("Manual");
    await expect(page.locator(".fb-header").getByRole("button", { name: "Refresh", exact: true })).toBeEnabled();
  } finally { await env.close(); await sidebar.close(); }
});

test("unanswered review expires without saving", async ({ page, context }) => {
  const sidebar = await context.newPage();
  let fireExpiry: (() => void) | undefined;
  const env = await setup(page, sidebar, 1400, { schedule: (callback, delay) => {
    if (delay === 60_000) fireExpiry = callback;
    return setTimeout(callback, delay);
  } });
  try {
    await section(page, "Intake").click();
    const label = page.getByRole("textbox", { name: "Label", exact: true });
    await label.fill("ready");
    await page.getByRole("button", { name: "Review changes" }).click();
    const card = sidebar.getByRole("region", { name: "Review settings change" });
    await expect(card).toBeVisible();
    if (!fireExpiry) throw new Error("The worker did not schedule expiry after 60 seconds.");
    fireExpiry();
    await expect(page.getByRole("status").filter({ hasText: "expired" })).toBeVisible();
    await expect(card).toHaveCount(0);
    await expect(label).toHaveValue("ready");
    const saved = await env.host.settings();
    expect(saved.ok && saved.source).toBe("defaults");
  } finally { await env.close(); await sidebar.close(); }
});

test("stale review preserves draft and reads the changed file", async ({ page, context }) => {
  const sidebar = await context.newPage(); const env = await setup(page, sidebar);
  try {
    await section(page, "Intake").click();
    const label = page.getByRole("textbox", { name: "Label", exact: true });
    await label.fill("ready");
    await page.getByRole("button", { name: "Review changes" }).click();
    const card = sidebar.getByRole("region", { name: "Review settings change" });
    await expect(card).toBeVisible();
    await env.host.changeLabel("external");
    await card.getByRole("button", { name: "Confirm save" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Factory settings changed" })).toBeVisible();
    await expect(sidebar.getByRole("alert").filter({ hasText: "Factory settings changed" })).toBeVisible();
    await expect(label).toHaveValue("ready");
    await expect(page.getByText("Not saved. Now: external")).toBeVisible();
  } finally { await env.close(); await sidebar.close(); }
});

test("Unknown settings section opens Automations", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings", params: { route: JSON.stringify({ tab: "settings", section: "unknown" }) } });
  await expect(page.getByRole("region", { name: "Automations", exact: true })).toBeVisible();
});

for (const width of BOARD_WIDTHS) test(`Settings drafts and controls at ${width}px`, async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings", width });
  await section(page, "Intake").click();
  await page.getByRole("switch", { name: "Manual requests" }).click();
  const repository = page.getByRole("textbox", { name: "Repository" });
  await repository.fill("invalid");
  await expect(page.getByRole("alert").filter({ hasText: "owner/name" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Review changes" })).toBeDisabled();
  await repository.fill("owner/repo");
  await section(page, "Archive").click();
  await page.getByRole("combobox", { name: "Keep ended runs" }).selectOption({ label: "Forever" });
  await page.getByRole("button", { name: "Increase Always keep at least" }).click();
  await section(page, "Gates and guardrails").click();
  await page.getByRole("switch", { name: "Plan approval" }).click();
  await page.getByRole("button", { name: "Increase Default rework limit" }).click();
  await page.getByRole("combobox", { name: "Escalate after" }).selectOption({ label: "8 h" });
  await section(page, "Decisions").click();
  await page.getByRole("combobox", { name: "Role start" }).selectOption({ label: "Hold the item for you" });
  await expectNoSideScroll(page);
  await section(page, "Intake").click();
  await expect(repository).toHaveValue("owner/repo");
  await page.reload();
  await section(page, "Intake").click();
  await expect(repository).toHaveValue("owner/repo");
  await page.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(repository).not.toHaveValue("owner/repo");
});
