import { expect, test, type Page } from "@playwright/test";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

const sections = (page: Page) => page.getByRole("navigation", { name: "Settings sections" });
const requests = (page: Page) => page.evaluate(() => {
  const host = window as unknown as { __boardRequests: { name: string; input: unknown }[] };
  return host.__boardRequests;
});

for (const width of BOARD_WIDTHS) test(`Settings shows sections at ${width}px`, async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings", width });
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await expect(settings.getByRole("heading", { name: "Factory settings" })).toBeVisible();
  for (const section of ["Automations", "Intake", "Archive", "Gates and guardrails", "Decisions"]) {
    await sections(page).getByRole("button", { name: section, exact: true }).click();
    const panel = settings.getByRole("region", { name: section, exact: true });
    await expect(panel.getByRole("heading", { name: section, exact: true })).toBeVisible();
    if (section === "Automations") await expect(panel.getByRole("switch").or(panel.getByRole("combobox"))).toHaveCount(0);
    await expect(panel.getByRole("button", { name: /Create in Orca|Add rule/ })).toHaveCount(0);
    if (section === "Intake") {
      const row = panel.getByRole("row").filter({ hasText: /files under: src\/deeply-nested-directory/ });
      await expect(row.getByText("Inactive: Unknown workstream: docs")).toBeVisible();
    }
    await expectNoSideScroll(page);
  }
  expect(errors).toEqual([]);
});

test("A missing repository turns off GitHub intake without reporting an automation creation failure", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings-unconfigured" });
  const labelTrigger = page.getByRole("row").filter({ has: page.getByRole("rowheader", { name: /GitHub label trigger/ }) });
  await expect(labelTrigger.getByText("No GitHub repository configured", { exact: true })).toBeVisible();
  await expect(labelTrigger.getByText("Not created", { exact: true })).toHaveCount(0);
  await labelTrigger.getByRole("button", { name: "Intake →", exact: true }).click();
  const source = page.locator(".bs-rows > div").filter({ hasText: "GitHub issues" });
  await expect(source.getByRole("switch", { name: "GitHub issues" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("textbox", { name: "Repository" })).toHaveValue("");
  await expect(page.getByText("this project’s origin")).toHaveCount(0);
});

test("Automations separates configured triggers, detected installs and unavailable history", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings-history-error" });
  const panel = page.getByRole("region", { name: "Automations", exact: true });
  await expect(panel.getByRole("columnheader", { name: "Configured trigger" })).toBeVisible();
  const sweep = panel.getByRole("row").filter({ hasText: "Intake sweep" });
  await expect(sweep.getByText("Installed", { exact: true })).toBeVisible();
  await expect(sweep.getByText("History unavailable", { exact: true })).toBeVisible();
  await expect(panel.getByText("Never", { exact: true })).toHaveCount(0);
  const labelTrigger = panel.getByRole("row").filter({ hasText: "GitHub label trigger" });
  await expect(labelTrigger.getByText(/github.labeled repository=example\/software/)).toBeVisible();
  await expect(labelTrigger.getByText("Status unverified", { exact: true })).toBeVisible();
  await expect(panel.getByRole("rowheader", { name: /Stage hand-off/ })).toHaveCount(0);
});

test("A flow warning does not hide recorded automation runs", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings-flow-warning" });
  const panel = page.getByRole("region", { name: "Automations", exact: true });
  await expect(panel.getByText(/Support is invalid/)).toBeVisible();
  await expect(panel.getByRole("row").filter({ hasText: "Intake sweep" })).toContainText("1 min ago · 3 new · 3 routed");
  await expect(panel.getByRole("row").filter({ hasText: "Stage hand-off" })).toContainText("4 min ago");
  await expect(panel.getByRole("row").filter({ hasText: "GitHub label trigger" })).toContainText("Never");
  await expect(panel).not.toContainText("ran · ");
});

test("Settings keeps keyboard focus and permits navigation while the automation probe refreshes", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings-refresh-held" });
  await expect(page.getByText("Installed", { exact: true }).first()).toBeVisible();
  const selected = sections(page).getByRole("button", { name: "Automations", exact: true });
  await selected.focus();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect.poll(async () => (await requests(page)).filter(({ name }) => name === "api.intakeAutomations").length).toBe(2);
  await expect(selected).toBeFocused();
  await expect(page.getByText("Installed", { exact: true }).first()).toBeVisible();
  await selected.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Intake", exact: true })).toBeVisible();
  await page.evaluate(() => {
    if ("__releaseBoardRefresh" in window && typeof window.__releaseBoardRefresh === "function") window.__releaseBoardRefresh();
  });
});

test("Intake opens the project canvas without its stale Workstreams selection and supports Back", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings", production: true });
  const tabs = page.getByRole("navigation", { name: "Factory views" });
  await tabs.getByRole("button", { name: "Workstreams", exact: true }).click();
  const canvas = page.getByRole("region", { name: "Workstreams", exact: true });
  const support = canvas.getByRole("button", { name: "Support", exact: true });
  await support.click();
  await expect(support).toHaveAttribute("aria-pressed", "true");
  await tabs.getByRole("button", { name: "Settings", exact: true }).click();
  await sections(page).getByRole("button", { name: "Intake", exact: true }).click();
  const panel = page.getByRole("region", { name: "Intake", exact: true });
  await expect(panel.getByRole("row").filter({ hasText: "label: bug" })).toContainText("Support");
  await expect(panel.locator(".bs-badge.bs-tone").filter({ hasText: "Support" }).first()).toBeVisible();
  await expect(panel.locator(".bs-handoff").getByRole("button", { name: "Open the Workstreams canvas →" })).toBeVisible();
  await panel.getByRole("button", { name: "Open the Workstreams canvas →" }).click();
  await expect(canvas.getByRole("button", { name: "Development", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(support).toHaveAttribute("aria-pressed", "false");
  await page.getByRole("button", { name: /Back to Settings/ }).click();
  await expect(panel.getByRole("heading", { name: "Intake", exact: true })).toBeVisible();
});

test("The hold fallback routes unmatched intake to the owner but holds workflow decisions", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings-hold-route" });
  await sections(page).getByRole("button", { name: "Intake", exact: true }).click();
  const panel = page.getByRole("region", { name: "Intake", exact: true });
  await expect(panel.getByText(/Use the selected target, otherwise the first matching rule\. If no rule matches: Needs routing — pick a route in sidebar Approvals/)).toBeVisible();
  await panel.getByRole("button", { name: "Settings › Decisions →" }).click();
  const decisions = page.getByRole("region", { name: "Decisions", exact: true });
  await expect(decisions.getByRole("row", { name: /Inbox routing/ })).toContainText("Hold the item for you");
});

test("Archive shows retention impact, named storage, and a distinct host-wide last clean-up", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings-preview-error" });
  await sections(page).getByRole("button", { name: "Archive", exact: true }).click();
  const archive = page.getByRole("region", { name: "Archive", exact: true });
  await expect(archive.getByRole("combobox", { name: "Keep ended runs" })).toHaveValue("45");
  await expect(archive.getByText("150 runs", { exact: true })).toBeVisible();
  await expect(archive.getByRole("alert")).toContainText("Retention history unavailable");
  await expect(archive.getByText(/Next clean-up would remove/)).toHaveCount(0);
  await archive.getByRole("button", { name: "Retry" }).click();
  await expect(archive.getByText("Next clean-up would remove 12 runs (about 12 KB).", { exact: true })).toBeVisible();
  await expect(archive.getByText("2 kept for open items.", { exact: true })).toBeVisible();
  await expect(archive.getByText("4 kept by the minimum, even though they are older than 45 days.", { exact: true })).toBeVisible();
  await expect(archive.getByText("Last clean-up on this host: Never", { exact: true })).toBeVisible();
  await expect(archive.getByText("/archive", { exact: true })).toBeVisible();
});

test("Settings shows the default gate values and actual decision fallbacks", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings" });
  await sections(page).getByRole("button", { name: "Gates and guardrails" }).click();
  const gates = page.getByRole("region", { name: "Gates and guardrails", exact: true });
  await expect(gates.getByText("2 rounds", { exact: true })).toBeVisible();
  await expect(gates.getByRole("combobox", { name: "Escalate after" })).toHaveValue("4");
  await expect(gates.getByText(/unless its stage or incoming link sets a limit/)).toBeVisible();
  await sections(page).getByRole("button", { name: "Decisions", exact: true }).click();
  const decisions = page.getByRole("region", { name: "Decisions", exact: true });
  await expect(decisions.getByRole("columnheader", { name: "Asked when" })).toBeVisible();
  await expect(decisions.getByRole("row").filter({ hasText: "Role start" })).toContainText("Team lead decides");
  await expect(decisions.getByText("Injection screen", { exact: true })).toHaveCount(0);
});

const designSections = [
  ["automations", "Automations"], ["intake", "Intake"], ["archive", "Archive"],
  ["gates", "Gates and guardrails"], ["decisions", "Decisions"],
] as const;

for (const [width, theme] of [[1400, "dark"], [1400, "light"], [800, "dark"]] as const) {
  test(`Settings sections look right at ${width}px ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings", width, theme });
    const covered = width === 1400 && theme === "dark" ? designSections : [designSections[1]];
    for (const [id, title] of covered) {
      await sections(page).getByRole("button", { name: title, exact: true }).click();
      await expectLook(page, page.getByRole("region", { name: title, exact: true }), `board-settings-${id}-${width}-${theme}.png`);
      await expectNoSideScroll(page);
    }
    expect(errors).toEqual([]);
  });
}

test("The Settings section card fills the panel at 1400px", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings", width: 1400 });
  await sections(page).getByRole("button", { name: "Gates and guardrails", exact: true }).click();
  const card = page.locator(".bs-panel");
  await expect(card).toBeVisible();
  expect((await card.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(500);
  await expectNoSideScroll(page);
});

test("Invalid settings show the path and open only the project's existing factory file", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings-error" });
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await expect(settings.getByRole("alert")).toContainText("/fixtures/web/.conductor/factory.json");
  await expect(settings.getByText(/These are the defaults/)).toHaveCount(0);
  await settings.getByRole("button", { name: "Open factory.json" }).click();
  expect((await requests(page)).filter(({ name }) => name === "api.settingsOpenFile")).toEqual([
    { name: "api.settingsOpenFile", input: { projectId: "web" } },
  ]);
});

test("Missing settings are shown as defaults without a file-creation action", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings-defaults" });
  await expect(page.getByText("No factory.json yet. These are the defaults.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open factory.json" })).toHaveCount(0);
  await sections(page).getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Keep ended runs" })).toHaveValue("null");
  await expect(page.getByText("200 runs", { exact: true })).toBeVisible();
  await expect(page.getByText("Runs are not deleted automatically.")).toBeVisible();
  await expect(page.getByText("Last clean-up on this host: Never", { exact: true })).toBeVisible();
});

test("Skills promises no stage stop until stages really check skills", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "skills-board" });
  await sections(page).getByRole("button", { name: "Skills", exact: true }).click();
  const panel = page.getByRole("region", { name: "Skills", exact: true });
  await expect(panel.getByText(/accessibility-review\. A role starts without it and Activity says so\. Install it, then Rescan\./)).toBeVisible();
  await expect(panel.getByText(/stage's skill is missing|stops the item|Settings below/)).toHaveCount(0);
  await expect(panel.getByRole("combobox")).toHaveCount(0);
});
