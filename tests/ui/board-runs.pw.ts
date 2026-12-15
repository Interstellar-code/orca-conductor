import { expect, test } from "@playwright/test";
import type {} from "../../dev/board-harness";
import { openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

declare global {
  interface Window {
    __boardRequests: { name: string; input: unknown }[];
  }
}

test("Runs filters and selects a live or ended report", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-board" });
  await expect(page.getByRole("button", { name: /All 3/ })).toBeVisible();
  await page.getByRole("button", { name: /Needs you 1/ }).click();
  await expect(page.getByRole("button", { name: /First live run/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Run report" })).toContainText("No work item");
  await expect(page.getByRole("button", { name: /Ended run/ })).toHaveCount(0);
  await page.getByRole("button", { name: /All 3/ }).click();
  await page.getByRole("button", { name: /Ended run/ }).click();
  await expect(page.getByRole("region", { name: "Run report" })).toContainText("Ended run");
  await expectNoSideScroll(page);
  expect(errors).toEqual([]);
});

test("embedded Where opens Support QA in place and preserves the selected run", async ({ page, context }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-stage-link", production: true });
  await page.getByRole("button", { name: /Second live run/ }).click();
  const report = page.getByRole("region", { name: "Run report" });
  await report.getByRole("button", { name: "Support › QA →" }).click();
  await expect(page.getByRole("complementary", { name: "QA" }).getByText("Check patch")).toBeVisible();
  expect(context.pages()).toEqual([page]);
  expect(await page.evaluate(() => window.__boardRequests.some(({ name }) => name === "api.openBoard"))).toBe(false);
  await page.getByRole("button", { name: /Back to Runs/ }).click();
  await expect(report.getByRole("heading", { name: "Second live run" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Second live run/ })).toHaveAttribute("aria-current", "true");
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

test("the selected Starting run keeps its selection when a report takes its place", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-starting", production: true });
  const detail = page.getByRole("region", { name: "Run report" });
  await page.getByRole("button", { name: /Starting run/ }).click();
  await expect(detail.getByRole("heading", { name: "Starting run" })).toBeVisible();
  await detail.getByRole("button", { name: "Open worktree" }).click();
  await expect(detail.getByRole("status")).toContainText("Opened the worktree /checkout/build.");
  await detail.getByRole("button", { name: "Show lead terminal" }).click();
  await expect(detail.getByRole("alert")).toContainText("Terminal is gone");
  await detail.getByRole("button", { name: "View brief approval" }).click();
  await expect(page.getByText("Confirm the migration brief", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm and start" })).toHaveCount(0);
  await page.getByRole("button", { name: /Back to Runs/ }).click();
  await page.evaluate(() => window.__boardFixture.completeStarting());
  await expect(detail.getByRole("heading", { name: "Second live run" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Second live run/ })).toHaveAttribute("aria-current", "true");
  await expect(detail).not.toContainText("no longer available");
});

test("a Starting chat lead does not offer a terminal-only action", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-chat", production: true });
  const detail = page.getByRole("region", { name: "Run report" });
  await expect(detail.getByRole("heading", { name: "Starting run" })).toBeVisible();
  await expect(detail.getByRole("button", { name: "Show lead terminal" })).toHaveCount(0);
});

for (const archived of [false, true]) {
  test(`a failed refresh keeps the ${archived ? "archived lite" : "live"} report and can recover`, async ({ page }) => {
    await openBoardPage(page, { tab: "runs", scenario: archived ? "runs-archived" : "runs-board", production: true });
    const detail = page.getByRole("region", { name: "Run report" });
    const title = detail.getByRole("heading", { name: archived ? "Ended run" : "First live run" });
    await expect(title).toBeVisible();
    if (archived) await expect(detail.getByText("Finish the requested update.")).toBeVisible();
    await page.evaluate(() => window.__boardFixture.failRunDetail());
    const error = detail.getByRole("alert");
    await expect(error).toContainText("Run detail unavailable");
    await expect(title).toBeVisible();
    if (archived) {
      await expectLook(page, detail, "board-runs-archived-retry.png");
      await expect(detail).toMatchAriaSnapshot({ name: "board-runs-archived-retry.aria.yml" });
    }
    await page.evaluate(() => window.__boardFixture.restoreRunDetail());
    await error.getByRole("button", { name: "Retry" }).click();
    await expect(error).toHaveCount(0);
    await expect(title).toBeVisible();
  });
}

test("Runs keeps stale stage labels as text and opens only its run's approvals", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true, width: 800 });
  await page.getByRole("button", { name: /Second live run/ }).click();
  const detail = page.getByRole("region", { name: "Run report" });
  await expect(detail.getByText("Development › Original Build stage", { exact: true })).toBeVisible();
  await expect(detail.getByRole("button", { name: /Original Build stage/ })).toHaveCount(0);
  await detail.getByRole("button", { name: "Approvals for this run · 1" }).click();
  await expect(page.getByRole("heading", { name: "Approvals for this run" })).toBeVisible();
  await expect(page.getByText("Review the migration plan", { exact: true })).toBeVisible();
  await expect(page.getByText("Confirm the migration brief", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /Back to Runs/ }).click();
  await expect(detail).toContainText("Second live run");
  await expectNoSideScroll(page);
});

test("Runs links to Archive and hands off operations to the existing Conductor panel", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  await page.getByRole("button", { name: "Open in the Conductor panel" }).click();
  await expect.poll(() => page.evaluate(() => window.__boardRequests.some(({ name }) => name === "api.openConductorPanel"))).toBe(true);
  await expect(page.getByRole("button", { name: /^(Start a run|Stop run|Answer .*)$/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Find older runs in Archive" }).click();
  await expect(page.getByRole("button", { name: /Back to Runs/ })).toBeVisible();
});

for (const width of [800, 1100, 1400]) {
  test(`Board routes only the eligible selected run at ${width}px`, async ({ page }) => {
    await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true, width, params: { "stop-review": "second", "open-panel": "error" } });
    const review = page.getByRole("button", { name: "Review Stop in Conductor" });
    await expect(review).toHaveCount(0);
    await page.getByRole("button", { name: /Second live run/ }).click();
    await review.click();
    await expect(page.getByRole("alert")).toContainText("Sidebar unavailable.");
    await expectNoSideScroll(page);
    await page.getByRole("button", { name: /Ended run/ }).click();
    await expect(review).toHaveCount(0);
    const writes = await page.evaluate(() => window.__boardRequests.filter(({ name }) => name === "api.reviewStopInConductor" || name === "api.stopRun"));
    expect(writes).toEqual([{ name: "api.reviewStopInConductor", input: { runId: "second" } }]);
  });
}

test("Runs does not read a requested report that is outside its list scope", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  await expect(page.getByRole("heading", { name: "First live run" })).toBeVisible();
  await page.evaluate(() => window.__boardFixture.routeTo({ tab: "runs", run: "in-other-project" }));
  await expect(page.getByRole("region", { name: "Run report" })).toContainText("This run is no longer available.");
  const reads = await page.evaluate(() => window.__boardRequests.filter(({ name }) => name === "api.boardRunDetail").map(({ input }) => input));
  expect(reads.length).toBeGreaterThan(0);
  expect(reads).toEqual(reads.map(() => ({ runId: "first", projectId: "web" })));
});

test("Runs reports a failed read without pretending the list is empty", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-error" });
  await expect(page.getByRole("alert")).toContainText("Runs unavailable");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});
