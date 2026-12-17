import { expect, test } from "@playwright/test";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

const tip = "The conductor takes in issues and ideas, routes each one to a workstream, starts the team for each stage and stops at the gates that need you. Open Workstreams to see every work item stage by stage.";
const states = ["Working", "Waiting on checks", "Needs you", "Escalated", "Shipped"];

for (const theme of ["dark", "light"] as const) {
  for (const width of BOARD_WIDTHS) {
    test(`Overview guide at ${width}px in ${theme}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      const errors = await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample", theme, width });
      await expect(page.getByText(tip, { exact: true })).toBeVisible();
      const legend = page.getByRole("group", { name: "Item states" });
      await expect(legend).toBeVisible();
      for (const state of states) await expect(legend).toContainText(state);
      await expect(legend.locator("i")).toHaveCount(5);
      await expectNoSideScroll(page);
      await expect(page.getByRole("list", { name: "Factory flow in numbers" })).toBeVisible();
      await expectLook(page, page.getByRole("region", { name: "Overview", exact: true }), `board-overview-guide-${theme}-${width}.png`);
      expect(errors).toEqual([]);
    });
  }
}

test("Dismissing the guide survives reopening the board", async ({ page, context }) => {
  const errors = await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample" });
  const close = page.getByRole("button", { name: "Hide this tip" });
  await expect(page.getByText(tip, { exact: true })).toBeVisible();
  await close.focus();
  await close.press("Enter");
  await expect(page.getByText(tip, { exact: true })).toHaveCount(0);
  const url = page.url();
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto(url);
  await expect.poll(() => reopened.evaluate(() => window.orca.plugin.request<boolean>("api.boardOverviewTip", {}))).toBe(true);
  await expect(reopened.getByRole("heading", { name: "Factory flow" })).toBeVisible();
  await expect(reopened.getByRole("group", { name: "Item states" })).toBeVisible();
  await expect(reopened.getByText(tip, { exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("A preference read failure is reported without showing a previously dismissed tip", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample", params: { tip: "read-error" } });
  await expect(page.getByRole("alert")).toContainText("Could not load the overview tip preference.");
  await expect(page.getByRole("button", { name: "Hide this tip" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Factory flow" })).toBeVisible();
});

test("A failed preference write keeps the tip and lets the user retry", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample", params: { tip: "save-error" } });
  const close = page.getByRole("button", { name: "Hide this tip" });
  await close.click();
  await expect(page.getByRole("alert")).toContainText("Could not save the overview tip preference.");
  await expect(page.getByText(tip, { exact: true })).toBeVisible();
  await expect(close).toBeEnabled();
});
