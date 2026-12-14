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

test("embedded report opens the run's Teams entry and returns to the selected run", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-board", production: true });
  await page.getByRole("button", { name: /Second live run/ }).click();
  const report = page.getByRole("region", { name: "Run report" });
  await report.getByRole("button", { name: "Build →" }).click();
  await expect(page.getByRole("button", { name: "Open team editor" })).toBeVisible();
  await expect(page.getByText(".conductor/teams/plan-build.team.json", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Back to Runs/ }).click();
  await expect(report).toContainText("Second live run");
});

test("a run's Activity count opens its item feed and returns to the selected run", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  const button = page.getByRole("button", { name: /Activity for this run/ });
  await expect(button).toHaveCount(0);
  await page.getByRole("button", { name: /Second live run/ }).click();
  await expect(button).toHaveText("Activity for this run · 1");
  await button.click();
  await expect(page.getByRole("button", { name: "Show every item" })).toContainText("W000001");
  await page.getByRole("button", { name: /Back to Runs/ }).click();
  await expect(page.getByRole("region", { name: "Run report" })).toContainText("Second live run");
});

test("the selected run opens its own worktree and reports a missing checkout inline", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-board", production: true });
  const report = page.getByRole("region", { name: "Run report" });
  await page.getByRole("button", { name: /Second live run/ }).click();
  await report.getByRole("button", { name: "Open worktree" }).click();
  await expect(report.getByRole("status")).toContainText("Opened the worktree /checkout/build.");
  await page.getByRole("button", { name: /First live run/ }).click();
  await report.getByRole("button", { name: "Open worktree" }).click();
  await expect(report.getByRole("alert")).toContainText("The worktree is gone: /checkout/qa");
  await page.getByRole("button", { name: /Ended run/ }).click();
  await report.getByRole("button", { name: "Open worktree" }).click();
  await expect(report.getByRole("status")).toContainText("The worktree is at /checkout/ended.");
});

test("a starting run can open its lead's worktree before a report exists", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-starting", production: true });
  const detail = page.getByRole("region", { name: "Run report" });
  await expect(detail.getByRole("heading", { name: "Starting run" })).toBeVisible();
  await detail.getByRole("button", { name: "Open worktree" }).click();
  await expect(detail.getByRole("status")).toContainText("Opened the worktree /checkout/build.");
});

test("Runs reports a failed read without pretending the list is empty", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-error" });
  await expect(page.getByRole("alert")).toContainText("Runs unavailable");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});
