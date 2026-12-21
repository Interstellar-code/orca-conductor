import { expect, type Locator, type Page } from "@playwright/test";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

/** The run-report harness that npm run test:ui builds first (dev/build-harness.mjs): the real report on a fake Orca. */
const harnessFile = resolve("dev/run-harness.html");

/** The fixtures are dated relative to the page clock, so a fixed clock keeps "ago" text and screenshots stable. */
export const NOW = new Date("2026-11-16T12:00:00Z");

/** Opens one fixture run in the report and waits until it has loaded. */
export async function openRun(page: Page, run: string, theme: "dark" | "light" = "dark", clock = NOW): Promise<void> {
  if (!existsSync(harnessFile)) throw new Error("dev/run-harness.html is missing: run npm run test:ui, which builds it first.");
  await page.clock.setFixedTime(clock);
  await page.goto(`${pathToFileURL(harnessFile).href}?run=${encodeURIComponent(run)}&theme=${theme}`);
  await expect(page.getByText("Loading the run")).toHaveCount(0);
}

/** The panel harness (dev/build-teams-harness.mjs): the real panel on the same fake Orca. */
const panelFile = resolve("dev/panel-harness.html");

export const SIDEBAR_NOW = new Date("2026-12-08T17:00:00Z");
export const SIDEBAR_WIDTHS = [400, 480, 560] as const;

export async function openSidebar(page: Page, {
  tab = "Runs", scenario = "runs-none", width = 480, theme = "dark", params = {}, waitUntilReady = true, clock = SIDEBAR_NOW,
}: { tab?: "Overview" | "Inbox" | "Approvals" | "Runs"; scenario?: string; width?: number; theme?: "dark" | "light"; params?: Record<string, string>; waitUntilReady?: boolean; clock?: Date | null } = {}): Promise<void> {
  if (!existsSync(panelFile)) throw new Error("dev/panel-harness.html is missing: run npm run test:ui, which builds it first.");
  if (clock) await page.clock.setFixedTime(clock);
  await page.setViewportSize({ width, height: 1000 });
  const url = pathToFileURL(panelFile);
  url.search = new URLSearchParams({ ...params, sidebar: scenario, theme }).toString();
  await page.goto(url.href);
  if (!waitUntilReady) return;
  await expect(page.getByRole("heading", { name: "Conductor Software Factory" })).toBeVisible();
  await page.getByRole("tab", { name: new RegExp(`^${tab}(?:\\s|$)`) }).click();
}

/** Opens an Overview fixture without selecting a tab, so bootstrap remains under test. */
export async function openOverview(page: Page, scenario: string, width = 480, params: Record<string, string> = {}): Promise<void> {
  await openSidebar(page, { scenario: "runs-none", width, params: { overview: scenario, ...params }, waitUntilReady: false });
  await expect(page.getByRole("heading", { name: "Conductor Software Factory" })).toBeVisible();
}

export async function setFocus(page: Page, focus: "main" | "feature" | "other" | "none"): Promise<void> {
  await page.evaluate((value) => {
    const harness = window as unknown as { __setFocus(value: string): void };
    harness.__setFocus(value);
  }, focus);
  const label = page.locator(".sidebar-project");
  if (focus === "none") await expect(label).toHaveCount(0);
  else {
    const workspace = { main: "web · main", feature: "web · feature · main", other: "support · other · main" }[focus];
    await expect(label).toHaveText(new RegExp(`^${workspace}(?: · factory (?:running|paused))?$`));
  }
}

/** Compares a part of the page with its screenshot reference; macOS only, since fonts and rendering differ per OS. */
export async function expectLook(page: Page, target: Locator, name: string | string[]): Promise<void> {
  if (process.platform !== "darwin") return;
  await page.mouse.move(0, 0);
  await expect(target).toHaveScreenshot(name);
}

export async function checkRoleStart(page: Page, panel: Locator, scenario: string, surface: string, width: number, theme: string) {
  const select = panel.getByRole("combobox", { name: /^Checked by/ });
  const off = scenario.endsWith("-off");
  await expect(select.locator("option")).toHaveText(off ? ["Command", "Unavailable check"] : ["Command, then Jev", "Jev"]);
  await expect(select).toHaveValue(off ? "jev" : "command");
  if (off) {
    await expect(select.locator("option[value=jev]")).toBeDisabled();
    await expect(page.locator("body")).not.toContainText(/Jev/i);
  } else {
    await expect(panel).toContainText("Only an unclear command result goes to Jev.");
    await expect(panel.getByRole("link", { name: "Manage in Settings →" })).toBeVisible();
  }
  const field = select.locator("..");
  await field.evaluate(node => node.scrollIntoView({ block: "center" }));
  await expect(select).toBeInViewport({ ratio: 1 });
  const key = `readout-${surface}-${scenario}`;
  await expect(field).toMatchAriaSnapshot({ name: `${key}.aria.yml` });
  await expectLook(page, field, `${key}-${width}-${theme}.png`);
  await expectNoSideScroll(page);
  if (!off) {
    await select.selectOption("jev");
    await expect(panel.getByRole("textbox", { name: "Command", exact: true })).toHaveCount(0);
    if (theme === "light") {
      await select.selectOption("command");
      await expect(panel.getByRole("textbox", { name: "Command", exact: true })).toHaveValue("unit");
    }
  }
  await panel.getByRole("textbox", { name: "Instructions" }).fill("Check this role’s condition.");
  await panel.getByRole("button", { name: "Apply" }).click();
  for (let step = 0; step < 2; step++) await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  return { kind: "condition", text: "Tests pass", command: "unit", check: off || theme === "dark" ? "jev" : "command" };
}

export async function pickWithIncompleteUsage(page: Page) {
  await page.getByRole("button", { name: /Edit UI testing/ }).click();
  const skill = page.getByRole("button", { name: "webapp-testing", exact: true });
  await skill.click();
  await expect(skill).toHaveAttribute("aria-pressed", "true");
  await page.locator(".tz-steps").getByRole("button", { name: /Fixed roles/ }).click();
  await page.getByRole("button", { name: "Edit tester", exact: true }).click();
  const panel = page.getByRole("dialog", { name: "Edit role" });
  await expect(panel.locator(".tz-chip-skill")).toHaveText("webapp-testing");
  await expect(panel).not.toContainText("UI testers could not be read.");
  await page.keyboard.press("Escape");
}

export async function reviewSoloTeam(page: Page) {
  const steps = page.locator(".tz-steps");
  await page.getByRole("button", { name: "Edit team", exact: true }).click();
  await steps.getByRole("button", { name: /UI testing/ }).click();
  await page.getByRole("button", { name: "webapp-testing", exact: true }).first().click();
  await expect(page.locator(".tz-body .te-chip")).toHaveText(["Orca browser", "Orca computer use", "webapp-testing"]);
  await steps.getByRole("button", { name: /Collaboration/ }).click();
  await page.getByRole("radio", { name: /^None/ }).check();
  await expect(steps).not.toContainText("UI testing");
  await steps.getByRole("button", { name: /Review/ }).click();
  await expect(page.locator(".tz-body")).toContainText("None starts no members, so the fixed roles are not used.");
  await expect(page.locator(".tz-wizard")).not.toContainText("UI testing");
  await expect(page.getByRole("button", { name: "Save changes" })).toBeEnabled();
}

export async function checkRestoredUiRoles(page: Page) {
  await page.getByRole("button", { name: "Edit team", exact: true }).click();
  const steps = page.locator(".tz-steps");
  await expect(steps).not.toContainText("UI testing");
  for (const mode of ["Auto", "Team", "Delegation"]) {
    await steps.getByRole("button", { name: /Collaboration/ }).click();
    await page.getByRole("radio", { name: new RegExp(`^${mode}`) }).check();
    await steps.getByRole("button", { name: /UI testing/ }).click();
    await expect(page.locator(".tz-body .te-chip")).toHaveText(["Orca browser", "Orca computer use", "webapp-testing"]);
    await expect(page.getByText("Pick a UI tester for qa-missing.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Next →" })).toBeDisabled();
    await steps.getByRole("button", { name: /Review/ }).click();
    await expect(page.locator(".tz-body")).toContainText("qa-missing has UI testing on but no UI tester.");
    await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
    await steps.getByRole("button", { name: /Collaboration/ }).click();
    await page.getByRole("radio", { name: /^None/ }).check();
    await expect(steps).not.toContainText("UI testing");
  }
}

export async function expectChipReason(chip: Locator, text: string) {
  const reason = chip.getByText(text, { exact: true });
  await expect(reason).toBeVisible();
  expect(await reason.evaluate(node => {
    const bounds = node.parentElement!.getBoundingClientRect();
    const label = node.getBoundingClientRect();
    return label.left >= bounds.left && label.right <= bounds.right && label.top >= bounds.top &&
      label.bottom <= bounds.bottom && node.scrollWidth <= node.clientWidth;
  })).toBe(true);
}

export async function checkLongTesterAgentChange(panel: Locator) {
  const agent = panel.getByRole("combobox", { name: "Agent" });
  await agent.fill("codex"); await agent.press("Enter"); await agent.blur();
  for (const width of [1400, 360]) {
    await panel.page().setViewportSize({ width, height: 1200 });
    await expectChipReason(panel.locator(".te-ui-chip"), "not for Codex");
    await expectChipReason(panel.locator(".tz-ui-added"), "· not found by Orca");
    await expectNoSideScroll(panel.page());
  }
}

/** Fails when the page scrolls sideways: content wider than the viewport. */
export async function expectNoSideScroll(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, "page is wider than the viewport").toBeLessThanOrEqual(0);
}
