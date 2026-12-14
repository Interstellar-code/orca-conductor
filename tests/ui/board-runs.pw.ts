import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";
import { expectNoSideScroll } from "./harness";

test("Runs filters and selects a live or ended report", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-board" });
  await expect(page.getByRole("button", { name: /All 3/ })).toBeVisible();
  await page.getByRole("button", { name: /Needs you 1/ }).click();
  await expect(page.getByRole("button", { name: /First live run/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Ended run/ })).toHaveCount(0);
  await page.getByRole("button", { name: /All 3/ }).click();
  await page.getByRole("button", { name: /Ended run/ }).click();
  await expect(page.getByRole("region", { name: "Run report" })).toContainText("Ended run");
  await expectNoSideScroll(page);
  expect(errors).toEqual([]);
});

test("Runs reports a failed read without pretending the list is empty", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-error" });
  await expect(page.getByRole("alert")).toContainText("Runs unavailable");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});
