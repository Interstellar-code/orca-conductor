import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { buildSync } from "esbuild";
import { pathToFileURL } from "node:url";
import type { settingsReviewHost as SettingsReviewHost } from "../../dev/settings-review-host";
import { openBoardPage, BOARD_WIDTHS } from "./board-harness";
import { expectLook, expectNoSideScroll, openSidebar } from "./harness";

type Schedule = (callback: () => void, delay: number) => NodeJS.Timeout;
async function setup(board: Page, sidebar: Page, width = 1400, schedule?: Schedule) {
  const root = await mkdtemp(join(tmpdir(), "board-settings-ui-"));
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
  const bind = (page: Page, surface: "board" | "sidebar") => page.exposeFunction("__settingsWorker", (name: string, input: unknown) => {
    if (name === "api.factorySettings") return host.settings();
    if (name === "api.openConductorPanel") { sidebarOpened++; return null; }
    return host.request(name, input, surface);
  });
  await bind(board, "board"); await bind(sidebar, "sidebar");
  await openSidebar(sidebar, { params: { review: "settings" }, clock: null });
  await openBoardPage(board, { tab: "settings", feature: "settings", scenario: "settings", width });
  return { root, host, get sidebarOpened() { return sidebarOpened; }, async close() { host.stop(); await rm(root, { recursive: true, force: true }); } };
}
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
  const env = await setup(page, sidebar, 1400, (callback, delay) => {
    if (delay === 60_000) fireExpiry = callback;
    return setTimeout(callback, delay);
  });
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
