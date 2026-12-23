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
  await expect(page.getByRole("button", { name: /All 8/ })).toBeVisible();
  await page.getByRole("button", { name: /Needs you 2/ }).click();
  await expect(page.getByRole("button", { name: /#52 Dark mode/ })).toBeVisible();
  await expect(page.getByRole("region", { name: "Run report" })).toContainText("Work item");
  await expect(page.getByRole("button", { name: /#34 Remove Chinese/ })).toHaveCount(0);
  await page.getByRole("button", { name: /All 8/ }).click();
  await page.getByRole("button", { name: /#34 Remove Chinese/ }).click();
  await expect(page.getByRole("region", { name: "Run report" })).toContainText("#34 Remove Chinese language support");
  await expectNoSideScroll(page);
  expect(errors).toEqual([]);
});

test("embedded Where opens Support QA in place and preserves the selected run", async ({ page, context }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-stage-link", production: true });
  await page.getByRole("button", { name: /#36 Rebrand/ }).click();
  const report = page.getByRole("region", { name: "Run report" });
  await report.getByRole("button", { name: "Support › QA →" }).click();
  await expect(page.getByRole("complementary", { name: "QA" }).getByText("Check patch")).toBeVisible();
  expect(context.pages()).toEqual([page]);
  expect(await page.evaluate(() => window.__boardRequests.some(({ name }) => name === "api.openBoard"))).toBe(false);
  await page.getByRole("button", { name: /Back to Runs/ }).click();
  await expect(report.getByRole("heading", { name: "#36 Rebrand Ensemble to Conductor" })).toBeVisible();
  await expect(page.getByRole("button", { name: /#36 Rebrand Ensemble to Conductor/ })).toHaveAttribute("aria-current", "true");
});

test("embedded report opens the run's Teams entry and returns to the selected run", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-board", production: true });
  await page.getByRole("button", { name: /#36 Rebrand Ensemble to Conductor/ }).click();
  const report = page.getByRole("region", { name: "Run report" });
  await report.getByRole("button", { name: "plan-build →" }).click();
  await expect(page.getByRole("button", { name: "Edit team" })).toBeVisible();
  await expect(page.getByText(".conductor/teams/plan-build.team.json", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /Back to Runs/ }).click();
  await expect(report).toContainText("#36 Rebrand Ensemble to Conductor");
});

test("a run's Activity count opens its item feed and returns to the selected run", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  const button = page.getByRole("button", { name: /Activity for this run/ });
  await expect(button).toHaveText("Activity for this run · 1");
  await page.getByRole("button", { name: /#36 Rebrand Ensemble to Conductor/ }).click();
  await expect(button).toHaveText("Activity for this run · 1");
  await button.click();
  await expect(page.getByRole("button", { name: "Show every item" })).toContainText("W000036");
  await page.getByRole("button", { name: /Back to Runs/ }).click();
  await expect(page.getByRole("region", { name: "Run report" })).toContainText("#36 Rebrand Ensemble to Conductor");
});

test("the selected run opens its own worktree and reports a missing checkout inline", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-board", production: true });
  const report = page.getByRole("region", { name: "Run report" });
  await page.getByRole("button", { name: /#36 Rebrand Ensemble to Conductor/ }).click();
  await report.getByRole("button", { name: "Open worktree" }).click();
  await expect(report.getByRole("status")).toContainText("Opened the worktree /checkout/build.");
  await page.getByRole("button", { name: /#52 Dark mode for the settings page/ }).click();
  await report.getByRole("button", { name: "Open worktree" }).click();
  await expect(report.getByRole("alert")).toContainText("The worktree is gone: /checkout/qa");
  await page.getByRole("button", { name: /#53 Start team runs/ }).click();
  await report.getByRole("button", { name: "Open worktree" }).click();
  await expect(report.getByRole("status")).toContainText("The worktree is at /checkout/ended.");
});

test("the selected Starting run keeps its selection when a report takes its place", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-starting", production: true });
  const detail = page.getByRole("region", { name: "Run report" });
  await page.getByRole("button", { name: /Starting run/ }).click();
  await expect(detail.getByRole("heading", { name: "Starting run" })).toBeVisible();
  await expect(detail.locator(".board-runs-status")).toContainText("needs you");
  await expect(detail.locator(".r-head-facts")).toContainText("Created");
  await detail.getByRole("button", { name: "Open worktree" }).click();
  await expect(detail.getByRole("status")).toContainText("Opened the worktree /checkout/build.");
  await detail.getByRole("button", { name: "Show lead terminal" }).click();
  await expect(detail.getByRole("alert")).toContainText("Terminal is gone");
  await detail.getByRole("button", { name: "View brief approval" }).click();
  await expect(page.getByText("Confirm the migration brief", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Confirm and start" })).toHaveCount(0);
  await page.getByRole("button", { name: /Back to Runs/ }).click();
  await page.evaluate(() => window.__boardFixture.completeStarting());
  await expect(detail.getByRole("heading", { name: "#36 Rebrand Ensemble to Conductor" })).toBeVisible();
  await expect(page.getByRole("button", { name: /#36 Rebrand Ensemble to Conductor/ })).toHaveAttribute("aria-current", "true");
  await expect(detail).not.toContainText("no longer available");
});

test("a Starting run shows the row's own status", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-starting", production: true, params: { "start-status": "working" } });
  const detail = page.getByRole("region", { name: "Run report" });
  await page.getByRole("button", { name: /Starting run/ }).click();
  await expect(detail.locator(".board-runs-status")).toHaveText("▶ working");
  await expect(detail.locator(".board-runs-status.needs")).toHaveCount(0);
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
    const title = detail.getByRole("heading", { name: archived ? "#53 Start team runs from an approved plan, without chat confirmation" : "#52 Dark mode for the settings page" });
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
  await page.getByRole("button", { name: /#36 Rebrand Ensemble to Conductor/ }).click();
  const detail = page.getByRole("region", { name: "Run report" });
  await expect(detail.getByText("Development › Original Build stage", { exact: true })).toBeVisible();
  await expect(detail.getByRole("button", { name: /Original Build stage/ })).toHaveCount(0);
  await detail.getByRole("button", { name: "Approvals for this run · 1" }).click();
  await expect(page.getByRole("heading", { name: "Approvals for this run" })).toBeVisible();
  await expect(page.getByText("Review the migration plan", { exact: true })).toBeVisible();
  await expect(page.getByText("Confirm the migration brief", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /Back to Runs/ }).click();
  await expect(detail).toContainText("#36 Rebrand Ensemble to Conductor");
  await expectNoSideScroll(page);
});

test("Runs links to Archive and hands off operations to the existing Conductor panel", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  await page.getByRole("button", { name: "Open in the Conductor panel" }).click();
  await expect.poll(() => page.evaluate(() => window.__boardRequests.some(({ name }) => name === "api.openConductorPanel"))).toBe(true);
  await expect(page.getByRole("button", { name: /^(Start a run|Stop run)$/ })).toHaveCount(0);
  await page.getByRole("region", { name: "Runs", exact: true }).getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByRole("button", { name: /Back to Runs/ })).toBeVisible();
});

for (const width of [800, 1100, 1400]) {
  test(`Board routes only the eligible selected run at ${width}px`, async ({ page }) => {
    await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true, width, params: { "stop-review": "second", "open-panel": "error" } });
    const review = page.getByRole("button", { name: "Review Stop in Conductor" });
    await expect(review).toHaveCount(0);
    await page.getByRole("button", { name: /#36 Rebrand Ensemble to Conductor/ }).click();
    await review.click();
    await expect(page.getByRole("alert")).toContainText("Sidebar unavailable.");
    await expectNoSideScroll(page);
    await page.getByRole("button", { name: /#53 Start team runs/ }).click();
    await expect(review).toHaveCount(0);
    const writes = await page.evaluate(() => window.__boardRequests.filter(({ name }) => name === "api.reviewStopInConductor" || name === "api.stopRun"));
    expect(writes).toEqual([{ name: "api.reviewStopInConductor", input: { runId: "second" } }]);
  });
}

test("Runs does not read a requested report that is outside its list scope", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  await expect(page.getByRole("heading", { name: "#52 Dark mode for the settings page" })).toBeVisible();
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
  await expect(page.getByRole("region", { name: "Run report" })).toHaveCount(0);
});

test("Runs fills desktop height and keeps both columns independently scrollable", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  await expect(page.locator(".board-runs-list")).toBeVisible();
  const panes = await page.evaluate(() => ({
    page: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    list: (document.querySelector(".board-runs-list") as HTMLElement).scrollHeight > (document.querySelector(".board-runs-list") as HTMLElement).clientHeight,
    report: (document.querySelector(".board-runs-detail") as HTMLElement).scrollHeight > (document.querySelector(".board-runs-detail") as HTMLElement).clientHeight,
  }));
  expect(panes.page).toBe(0);
  expect(panes.list).toBe(true);
  expect(panes.report).toBe(true);
});

test("Runs handoff remains at the top of the list", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  const handoff = page.locator(".board-runs-handoff");
  await expect(handoff).toBeVisible();
  await expect(handoff.getByRole("button", { name: "Open in the Conductor panel" })).toBeVisible();
  expect(await handoff.evaluate((node) => Boolean(node.compareDocumentPosition(document.querySelector(".board-runs-list")!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
});

test("Embedded report mirrors the row status and leads with Data flow", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  const report = page.getByRole("region", { name: "Run report" });
  await page.getByRole("button", { name: /#36 Rebrand/ }).click();
  await expect(report.locator(".board-runs-status")).toContainText("▶ working");
  const tabs = report.getByRole("tab");
  await expect(tabs).toHaveCount(6);
  await expect(tabs.nth(0)).toHaveText("Data flow");
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect(tabs.nth(0).getByRole("img")).toHaveCount(0);
  for (let index = 1; index < 6; index++) await expect(tabs.nth(index).locator(".r-tab-count")).toBeVisible();
  await tabs.nth(0).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
});

for (const [width, theme] of [[1400, "dark"], [1100, "dark"], [800, "light"], [360, "dark"], [360, "light"]] as const) {
  test(`Runs states stay readable without sideways scroll at ${width}px ${theme}`, async ({ page }) => {
    for (const scenario of ["runs-board", "runs-archived", "runs-starting", "runs-long-text", "runs-not-in-list"] as const) {
      await openBoardPage(page, { tab: "runs", scenario, width, theme, production: true });
      await expect(page.getByRole("heading", { name: "Runs", exact: true })).toBeVisible();
      await expectNoSideScroll(page);
    }
  });
}

test("Archived run shows a compact ended record and normal Archive link", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-archived", production: true });
  const report = page.getByRole("region", { name: "Run report" });
  await expect(report.getByRole("heading", { name: "#53 Start team runs from an approved plan, without chat confirmation" })).toBeVisible();
  await expect(report).toContainText("Ended run · from Archive");
  await expect(report).toContainText("Members · 4");
  await expect(report).toContainText("Item #53");
  await expect(report).toContainText("Team mode");
  await expect(report).toContainText("It ended in round 1 of 2.");
  await expect(report.getByRole("button", { name: "Open in Archive →" })).toBeVisible();
});

for (const width of [360, 700]) {
  for (const scenario of ["runs-archived", "runs-starting"] as const) {
    test(`${scenario} title remains wide at ${width}px`, async ({ page }) => {
      await openBoardPage(page, { tab: "runs", scenario, production: true, width });
      const report = page.getByRole("region", { name: "Run report" });
      const title = report.locator(".r-title");
      await expect(title).toBeVisible();
      expect((await title.boundingBox())!.width).toBeGreaterThanOrEqual(200);
      await expectNoSideScroll(page);
    });
  }
}

for (const empty of ["brief", "members"]) {
  test(`archived ${empty} missing remains readable`, async ({ page }) => {
    await openBoardPage(page, { tab: "runs", scenario: "runs-archived", production: true, params: { "archived-empty": empty } });
    const report = page.getByRole("region", { name: "Run report" });
    await expect(report.getByRole("heading", { name: "Brief", exact: true })).toBeVisible();
    if (empty === "brief") {
      await expect(report.getByText("Finish the requested update.")).toHaveCount(0);
      await expect(report.locator(".board-runs-lite-cards .r-panel").first().locator("p")).toHaveCount(1);
    } else {
      await expect(report.getByRole("heading", { name: "Members", exact: true })).toBeVisible();
      await expect(report.getByText("No members recorded.")).toBeVisible();
    }
    await expect(report.getByRole("button", { name: "Orchestrator" })).toHaveCount(0);
  });
}

test("archived delegation describes batches rather than rounds", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-delegation", production: true });
  const report = page.getByRole("region", { name: "Run report" });
  await expect(report).toContainText("Delegation mode");
  await expect(report).toContainText("It ended in batch 2.");
});

test("Empty and filtered-empty runs each show one dashed box", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-empty", production: true });
  await expect(page.locator(".board-runs-empty")).toHaveText("No runs yet.");
  await expect(page.getByRole("region", { name: "Run report" })).toHaveCount(0);
  await openBoardPage(page, { tab: "runs", scenario: "runs-filtered-empty", production: true });
  await page.getByRole("button", { name: /Needs you 0/ }).click();
  await expect(page.locator(".board-runs-empty")).toHaveText("No runs match this filter.");
});

test("The picked part survives polling and another run starts at Data flow", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  const report = page.getByRole("region", { name: "Run report" });
  const tabs = report.getByRole("tab");
  await tabs.nth(1).click();
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await report.evaluate((node) => { node.scrollTop = 160; });
  const scroll = await report.evaluate((node) => node.scrollTop);
  await page.evaluate(() => window.__boardFixture.completeStarting());
  await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => report.evaluate((node) => node.scrollTop)).toBe(scroll);
  await page.getByRole("button", { name: /#36 Rebrand/ }).click();
  await expect(tabs.nth(0)).toHaveAttribute("aria-selected", "true");
  await expect.poll(() => report.evaluate((node) => node.scrollTop)).toBe(0);
});

test("Flow parts and Answer navigate to their report content", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  const report = page.getByRole("region", { name: "Run report" });
  await report.getByRole("button", { name: "Answer UI →" }).click();
  await expect(report.getByRole("tab", { name: /Team board/ })).toHaveAttribute("aria-selected", "true");
  await expect(report.locator(".r-post").filter({ hasText: "Should system mode follow OS changes immediately?" })).toBeFocused();
  await report.getByRole("tab", { name: "Data flow" }).click();
  await report.getByRole("button", { name: "Task board: Details" }).click();
  await expect(report.getByRole("tab", { name: /Task board/ })).toHaveAttribute("aria-selected", "true");
  const bounds = await report.locator(".r-page .r-about").boundingBox();
  const tabBounds = await report.getByRole("tablist").boundingBox();
  expect(bounds && tabBounds && bounds.y >= tabBounds.y + tabBounds.height - 1).toBeTruthy();
});

test("All flows reveals the history heading below sticky tabs", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true, width: 1400 });
  const report = page.getByRole("region", { name: "Run report" });
  await report.getByRole("button", { name: /All flows \(/ }).first().click();
  const history = report.locator(".r-page > .stack > .r-panel:last-child .r-section-title");
  await expect(history).toBeInViewport();
  const bounds = await history.boundingBox();
  const tabs = await report.getByRole("tablist").boundingBox();
  expect(bounds && tabs && bounds.y >= tabs.y + tabs.height - 1).toBeTruthy();
});

for (const width of [800, 360]) {
  test(`diagram navigation reveals the chosen part at ${width}px`, async ({ page }) => {
    await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true, width });
    const report = page.getByRole("region", { name: "Run report" });
    await expect(report.locator(".r-diagram.stacked").getByText("Latest flows")).toBeVisible();
    await expect(report.locator(".r-diagram.stacked").getByRole("button", { name: /All flows \(/ })).toBeVisible();
    const part = report.getByRole("button", { name: "Task board: Details" });
    await part.scrollIntoViewIfNeeded();
    await part.click();
    const about = report.locator(".r-page .r-about");
    await expect(about).toBeInViewport();
    const bounds = await about.boundingBox();
    const tabBounds = await report.getByRole("tablist").boundingBox();
    expect(bounds && tabBounds && bounds.y >= tabBounds.y + tabBounds.height - 1).toBeTruthy();
  });
}

test("long text stays bounded in rows and archived pills", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-long-text", production: true, width: 360 });
  const row = page.locator(".board-runs-row").first();
  const team = row.locator(".board-runs-row-head .mono");
  await expect(team).toHaveAttribute("title", /extremely-long/);
  const dimensions = await row.locator(":scope > .muted").evaluate((node) => {
    const style = getComputedStyle(node);
    return { height: node.getBoundingClientRect().height, line: parseFloat(style.lineHeight) };
  });
  expect(dimensions.height).toBeLessThanOrEqual(dimensions.line * 3 + 1);
  await expectNoSideScroll(page);
  await page.getByRole("button", { name: /#53 Start team runs/ }).click();
  await expect(page.locator(".board-runs-pill").first()).toContainText("unbrokenmembername");
  await expectNoSideScroll(page);
});

test("worktree notice appears after the whole action row", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-board", production: true });
  const report = page.getByRole("region", { name: "Run report" });
  await expect(report.getByRole("button", { name: /Approvals for this run/ })).toBeVisible();
  await expect(report.getByRole("button", { name: /Activity for this run/ })).toBeVisible();
  await report.getByRole("button", { name: "Open worktree" }).click();
  const notice = report.getByRole("alert");
  await expect(notice).toContainText("worktree is gone");
  const toolbar = await report.getByRole("toolbar", { name: "Run actions" }).boundingBox();
  const message = await notice.boundingBox();
  expect(toolbar && message && message.y >= toolbar.y + toolbar.height).toBeTruthy();
});

for (const theme of ["dark", "light"] as const) {
  for (const [scenario, name] of [["runs-board", "full"], ["runs-archived", "archived"], ["runs-starting", "starting"], ["runs-error", "error"]] as const) {
    test(`Runs ${name} picture in ${theme}`, async ({ page }) => {
      await openBoardPage(page, { tab: "runs", scenario, production: true, theme });
      if (scenario === "runs-error") await expect(page.getByRole("alert")).toContainText("Runs unavailable");
      else await expect(page.getByRole("region", { name: "Run report" }).getByRole("heading").first()).toBeVisible();
      await expectLook(page, page.locator(".board-runs"), `board-runs-${name}-${theme}.png`);
    });
  }
}

test("Runs loading and missing selection are distinct", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", scenario: "runs-loading", production: true });
  await expect(page.getByRole("status").filter({ hasText: "Loading runs" })).toBeVisible();
  await openBoardPage(page, { tab: "runs", scenario: "runs-not-in-list", production: true });
  await expect(page.getByRole("region", { name: "Run report" })).toContainText("This run is no longer available.");
  expect(await page.evaluate(() => window.__boardRequests.some(({ name, input }) => name === "api.boardRunDetail" && !!input && typeof input === "object" && "runId" in input && input.runId === "missing"))).toBe(false);
});

for (const [scenario, message] of [["runs-empty", "board-runs-empty"], ["runs-error", "board-runs-error"]] as const) {
  test(`${scenario} message spans the tab`, async ({ page }) => {
    await openBoardPage(page, { tab: "runs", feature: "runs", scenario });
    const layout = (await page.locator(".board-runs-layout").boundingBox())!;
    const box = (await page.locator(`.${message}`).boundingBox())!;
    expect(box.width).toBeGreaterThan(layout.width - 2);
    await expect(page.getByRole("region", { name: "Run report" })).toHaveCount(0);
  });
}

test("runs-loading message spans the tab", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-loading" });
  await expect(page.getByRole("status").filter({ hasText: "Loading runs" })).toBeVisible();
  const layout = page.locator(".board-runs-layout");
  await expect(layout).toHaveClass(/\bsingle\b/);
  const box = (await page.locator(".board-runs-sidebar").boundingBox())!;
  expect(box.width).toBeGreaterThan((await layout.boundingBox())!.width - 2);
});

test("a filtered-empty Runs list keeps its two columns", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", feature: "runs", scenario: "runs-filtered-empty" });
  await page.getByRole("button", { name: "Working 0" }).click();
  await expect(page.locator(".board-runs-empty")).toHaveText("No runs match this filter.");
  await expect(page.locator(".board-runs-layout")).not.toHaveClass(/\bsingle\b/);
  const list = (await page.locator(".board-runs-sidebar").boundingBox())!;
  const report = (await page.getByRole("region", { name: "Run report" }).boundingBox())!;
  expect(report.x).toBeGreaterThan(list.x + list.width);
});
