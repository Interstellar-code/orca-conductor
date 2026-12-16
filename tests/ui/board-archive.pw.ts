import { expect, test, type Page } from "@playwright/test";
import type {} from "../../dev/board-harness";
import { openBoardPage } from "./board-harness";
import { expectNoSideScroll } from "./harness";

type HarnessRequests = { __boardRequests: { name: string; input: { q?: string; cursor?: string; endedAfter?: string } }[] };
async function archiveRequests(page: Page) {
  return page.evaluate(() => {
    const harness = window as unknown as HarnessRequests;
    return harness.__boardRequests.filter(({ name }) => name === "api.archiveRuns").map(({ input }) => input);
  });
}

test("pagination keeps its cutoff and cannot use an old cursor while a filter loads", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", production: true, archive: "paged" });
  const more = page.getByRole("button", { name: "Load more runs" });
  await expect(page.getByText("Showing 50 of 52 ended runs")).toBeVisible();
  const initialCutoff = (await archiveRequests(page))[0].endedAfter;
  expect(initialCutoff).toBeTruthy();
  await page.clock.setFixedTime(new Date("2026-12-08T17:05:00Z"));
  await more.click();
  await expect(page.getByText("Showing 52 of 52 ended runs")).toBeVisible();
  expect((await archiveRequests(page)).find(({ cursor }) => cursor)?.endedAfter).toBe(initialCutoff);
  await page.getByRole("combobox", { name: "Sort" }).selectOption("oldest");
  await expect(more).toBeEnabled();
  const search = page.getByRole("textbox", { name: /Search the archive/ });
  await search.fill("sidebar");
  await expect.poll(async () => (await archiveRequests(page)).some(({ q }) => q === "sidebar")).toBe(true);
  await expect(more).toBeDisabled();
  await page.evaluate(() => window.__boardFixture.releaseArchiveSearch());
  await expect(page.getByText("Showing 1 of 1 ended runs")).toBeVisible();
  await expect(more).toHaveCount(0);
  await search.fill("no matching record");
  await expect(page.getByText("No run matches")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toHaveValue("");
  await expect(page.getByRole("combobox", { name: "Sort" })).toHaveValue("newest");
  await expect(page.getByText("Showing 50 of 52 ended runs")).toBeVisible();
});

test("historical links reveal an off-page run and preserve selection and tabs during refresh", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", production: true, archive: "paged", width: 1100 });
  const archive = page.getByRole("region", { name: "Archive", exact: true });
  const heading = archive.getByRole("heading", { name: "Original intake", exact: true });
  await archive.getByRole("button", { name: /Original run/ }).click();
  await expect(heading).toBeVisible();
  await expect(archive.getByRole("combobox", { name: "Ended" })).toHaveValue("any");
  await expect(archive.getByRole("button", { name: /Original intake/, pressed: true })).toBeVisible();
  await archive.getByRole("tab", { name: "Members" }).press("ArrowRight");
  const tasks = archive.getByRole("tabpanel", { name: "Tasks" });
  await expect(tasks).toContainText("Route intake");
  const requestsBeforeRefresh = (await archiveRequests(page)).length;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(async () => (await archiveRequests(page)).length).toBeGreaterThan(requestsBeforeRefresh);
  await expect(archive.getByRole("button", { name: "Load more runs" })).toBeEnabled();
  await expect(heading).toBeVisible();
  await expect(tasks).toContainText("Route intake");
  await archive.getByRole("button", { name: "Retention →" }).click();
  await expect(page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Archive", exact: true })).toHaveAttribute("aria-current", "page");
  const back = page.getByRole("button", { name: "Back to Archive" });
  await back.click();
  await expect(heading).toBeVisible();
  await archive.getByRole("button", { name: "Development › Build →", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Build", exact: true })).toBeVisible();
  await back.click();
  await archive.getByRole("button", { name: "plan-build →", exact: true }).click();
  await expect(page.getByRole("region", { name: "Teams", exact: true }).getByRole("heading", { name: "Lead", exact: true })).toBeVisible();
  await back.click();
  await expect(heading).toBeVisible();
  await archive.getByRole("switch", { name: "Group by work item" }).click();
  await expect(archive.getByRole("heading", { name: "#41 Intake through Orca automations · 2 runs" })).toBeVisible();
  await expect(archive.getByRole("button", { name: /Planning.*plan-review/ })).toBeVisible();
  await expectNoSideScroll(page);
});

test("Back to Archive restores the selected run rather than the run opened from Runs", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", production: true, archive: "paged", width: 1100 });
  await page.getByRole("button", { name: /Fix sidebar/ }).click();
  await page.getByRole("button", { name: "Open in Archive" }).click();
  const archive = page.getByRole("region", { name: "Archive", exact: true });
  const sidebar = archive.getByRole("heading", { name: "Sidebar navigation loses the selected tab after refresh", exact: true });
  await expect(sidebar).toBeVisible();

  await archive.getByRole("button", { name: /Intake through Orca automations/ }).click();
  await archive.getByRole("button", { name: "Development › Planning →", exact: true }).click();
  await expect(page.getByRole("region", { name: "Workstreams", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back to Archive" }).click();
  await expect(archive.getByRole("heading", { name: "Intake through Orca automations", exact: true })).toBeVisible();
  await expect(archive.getByRole("button", { name: /Intake through Orca automations/, pressed: true })).toBeVisible();

  await page.evaluate(() => window.__boardFixture.routeTo({ tab: "archive", run: "R38" }));
  await expect(sidebar).toBeVisible();
});

test("a narrow Archive deep link opens detail and Back restores the selected row", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", production: true, archive: "paged", width: 720 });
  await expect(page.getByRole("heading", { name: "Archive", exact: true })).toBeVisible();
  await page.evaluate(() => window.__boardFixture.routeTo({ tab: "archive", run: "R40" }));
  await expect(page.getByRole("heading", { name: "Original intake", exact: true })).toBeVisible();
  const back = page.getByRole("button", { name: "← Back to list" });
  await expect(back).toBeFocused();
  await back.click();
  await expect(page.getByRole("heading", { name: "Original intake", exact: true })).toBeHidden();
  await expect(page.getByRole("button", { name: /Original intake/, pressed: true })).toBeFocused();
  await expectNoSideScroll(page);
});

test("Archive shows waiting and the current stage even before it has an ended run", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", production: true, archive: "waiting-checks" });
  await expect(page.getByText("Now: Waiting · verify-release", { exact: true })).toBeVisible();
});

test("Archive distinguishes no history from a filter with no matches", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", feature: "archive", archive: "empty" });
  await expect(page.getByRole("combobox", { name: "Ended" })).toHaveValue("30");
  await expect(page.getByText("No ended runs yet")).toBeVisible();
  await expect(page.getByText("A run moves here when it ends.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
});

test("Archive filters the list and opens either run in a journey", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", production: true });
  const archive = page.getByRole("region", { name: "Archive", exact: true });
  const count = archive.getByText(/Showing .* ended runs/);
  const workstream = archive.getByRole("combobox", { name: "Workstream" });
  const team = archive.getByRole("combobox", { name: "Team" });
  const ended = archive.getByRole("combobox", { name: "Ended" });
  const done = archive.getByRole("button", { name: "Done", exact: true });
  await workstream.selectOption("development");
  await ended.selectOption("any");
  await expect(count).toHaveText("Showing 2 of 2 ended runs");
  await team.selectOption("plan-review");
  await expect(count).toHaveText("Showing 1 of 1 ended runs");
  await done.click();
  await expect(done).toHaveAttribute("aria-pressed", "true");
  await archive.getByRole("button", { name: "Failed", exact: true }).click();
  await done.click();
  await expect(count).toHaveText("Showing 0 of 0 ended runs");
  await archive.getByRole("button", { name: "Clear filters" }).click();
  await expect(workstream).toHaveValue("");
  await expect(team).toHaveValue("");
  await expect(ended).toHaveValue("30");
  await expect(count).toHaveText("Showing 4 of 4 ended runs");
  await archive.getByRole("button", { name: /^Build · .* · Done$/ }).click();
  await expect(archive.getByRole("heading", { name: "Original intake", exact: true })).toBeVisible();
  await archive.getByRole("button", { name: /^Planning · .* · Done$/ }).click();
  await expect(archive.getByRole("heading", { name: "Intake through Orca automations", exact: true })).toBeVisible();
});

test("Archive retries list, detail and pagination errors without losing loaded rows", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "orca", {
      configurable: true,
      set(frame: Window["orca"]) {
        const request = frame.plugin.request.bind(frame.plugin);
        const failures = new Set(["api.archiveRuns", "api.archiveDetail", "page"]);
        frame.plugin.request = (name, input, options) => {
          const key = name === "api.archiveRuns" && input && typeof input === "object" && "cursor" in input && input.cursor ? "page" : name;
          if (failures.delete(key)) return Promise.reject(new Error("Connection lost"));
          return request(name, input, options);
        };
        Object.defineProperty(window, "orca", { value: frame });
      },
    });
  });
  await openBoardPage(page, { tab: "archive", production: true, archive: "paged", params: { report: "error" } });
  const retry = (scope: string) => page.getByRole("alert").filter({ hasText: scope }).getByRole("button", { name: "Retry" });
  await retry("Could not load archive: Connection lost").click();
  await retry("Could not load run: Connection lost").click();
  await page.getByRole("button", { name: "Load more runs" }).click();
  await expect(page.getByText("Showing 50 of 52 ended runs")).toBeVisible();
  await retry("Could not load more runs: Connection lost").click();
  await expect(page.getByText("Showing 52 of 52 ended runs")).toBeVisible();
  await page.getByRole("button", { name: "Open full report", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Report unavailable.");
});
