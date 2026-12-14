import { expect, test } from "@playwright/test";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectNoSideScroll } from "./harness";

for (const width of BOARD_WIDTHS) test(`Settings shows read-only sections at ${width}px`, async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings", width });
  const settings = page.getByRole("region", { name: "Settings", exact: true });
  await expect(settings.getByRole("heading", { name: "Factory settings" })).toBeVisible();
  for (const section of ["Automations", "Intake", "Archive", "Gates and guardrails", "Decisions"]) {
    await settings.getByRole("button", { name: section, exact: true }).click();
    await expect(settings.getByRole("heading", { name: section, exact: true })).toBeVisible();
  }
  await expect(page.getByRole("switch")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Create in Orca|Add rule|Save/ })).toHaveCount(0);
  await expectNoSideScroll(page);
  expect(errors).toEqual([]);
});

test("An unconfigured repository is not an automation creation failure", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings-unconfigured" });
  const labelTrigger = page.locator("article").filter({ has: page.getByRole("heading", { name: "GitHub label trigger" }) });
  await expect(labelTrigger.getByText("No GitHub repository configured", { exact: true })).toBeVisible();
  await expect(labelTrigger.getByText("Not created", { exact: true })).toHaveCount(0);
});

test("Settings shows resolved safety values without write controls", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings" });
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByText("45 days", { exact: true })).toBeVisible();
  await expect(page.getByText("150 runs", { exact: true })).toBeVisible();
  await expect(page.getByText(/Next clean-up would remove 12 runs.*2 kept for open items; 4 kept by the minimum/)).toBeVisible();
  await page.getByRole("button", { name: "Gates and guardrails" }).click();
  await expect(page.getByText(/Rework limit per stage: 2 rounds/)).toBeVisible();
  await expect(page.getByText(/Escalate after: 4 h/)).toBeVisible();
  await page.getByRole("button", { name: "Decisions", exact: true }).click();
  await expect(page.getByText(/Role start: Team lead decides/)).toBeVisible();
  await expect(page.getByText(/Injection screen/)).toHaveCount(0);
  await expect(page.getByRole("combobox")).toHaveCount(0);
});

test("Settings read failures do not show defaults", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings-error" });
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByText("No factory.json yet.")).toHaveCount(0);
});

test("Missing settings are shown as defaults without a file-creation action", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings-defaults" });
  await expect(page.getByText("No factory.json yet. These are the defaults.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Open factory.json" })).toHaveCount(0);
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByText("Forever", { exact: true })).toBeVisible();
  await expect(page.getByText("200 runs", { exact: true })).toBeVisible();
  await expect(page.getByText("Runs are not deleted automatically.")).toBeVisible();
  await expect(page.getByText("Last clean-up: Never", { exact: true })).toBeVisible();
});
