import { expect, test, type Locator, type Page } from "@playwright/test";
import type { RunListQuery } from "../../src/shared/views";
import { expectLook, expectNoSideScroll, openRun, openSidebar, setFocus, SIDEBAR_NOW, SIDEBAR_WIDTHS } from "./harness";

const factory = (page: Page) => page.getByRole("region", { name: "Factory runs" });
const checksRow = (page: Page) => factory(page).getByRole("link", { name: /waiting on checks/ });
const checksId = "factory-round-2-checks";
const title = "#46 Reviewer effort not passed to the OMP agent";
const activeQuery = { scope: "live", status: "active", limit: 50, projectId: "project" };
const checksQuery = { ...activeQuery, status: "closed", waitingOn: "checks" };
const requests = (page: Page) => page.evaluate((): RunListQuery[] => {
  if ("__runsRequests" in window && Array.isArray(window.__runsRequests)) return window.__runsRequests;
  throw new Error("Missing runs request recorder.");
});
const feed = async (page: Page) => (await requests(page)).filter((query) => query.scope === "live" && query.limit === 50);
const detailRequests = (page: Page) => page.evaluate(() => {
  if ("__runDetailRequests" in window && Array.isArray(window.__runDetailRequests)) return window.__runDetailRequests;
  throw new Error("Missing detail request recorder.");
});
const trigger = (page: Page, action: "settle" | "fail" | "hold" | "release") => page.evaluate((name) => {
  const hook = Reflect.get(window, `__${name}FactoryChecks`);
  if (typeof hook !== "function") throw new Error(`Missing Factory ${name} hook.`);
  hook();
}, action);

async function open(page: Page, factoryCase = "default", width = 480) {
  await openSidebar(page, { scenario: "runs-factory-line", width, theme: width === 480 ? "light" : "dark", params: { factoryCase } });
}

async function snapshot(page: Page, target: Locator, name: string) {
  await expectNoSideScroll(page);
  await expect(target).toMatchAriaSnapshot({ name: `factory-runs-${name}.aria.yml` });
  await expectLook(page, target, `factory-runs-${name}.png`);
}

for (const width of SIDEBAR_WIDTHS) {
  test(`${width}px Factory fields, current visit, accessible names and report link`, async ({ page }) => {
    await open(page, width === 400 ? "long" : "default", width);
    const region = factory(page);
    await expect(region.getByRole("heading")).toHaveText(`Factory runs · ${width === 400 ? 5 : 4}`);
    const row = region.getByRole("link", { name: `${title}, support, Support › QA, Round 2 of 2, waiting on checks, 3 h`, exact: true });
    await expect(row).toBeVisible();
    await expect(row.getByText("Support › QA", { exact: true })).toHaveCount(1);
    await expect(row.getByRole("link")).toHaveCount(0);
    await expect(row.getByRole("button")).toHaveCount(0);
    await expect(region.getByText("Round 1 of 2", { exact: true })).toBeVisible();
    await expect(region.getByText("Round 3, one past the limit", { exact: true })).toHaveAttribute("title", "Stage retry limit: 2.");
    if (width === 400) {
      const longRow = region.getByRole("link", { name: /Quality assurance and release verification.*Round 4, two past the limit/ });
      const round = longRow.getByText("Round 4, two past the limit", { exact: true });
      await expect(round).toBeVisible();
      expect(await round.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
    }
    await expect(region.getByText(/Old checks visit|Other project checks/)).toHaveCount(0);
    await expect(page.getByRole("tab", { name: new RegExp(`^Runs\\s*${width === 400 ? 5 : 4}$`) })).toBeVisible();
    expect(await feed(page)).toEqual([activeQuery, checksQuery]);
    await snapshot(page, region, `loaded-${width}-${width === 480 ? "light" : "dark"}`);
    await row.click();
    const actions = await page.evaluate(() => {
      if ("__sidebarActions" in window && Array.isArray(window.__sidebarActions)) return window.__sidebarActions;
      throw new Error("Missing sidebar action recorder.");
    });
    expect(actions).toContainEqual({ name: "api.openReport", input: { runId: checksId } });
  });

  test(`${width}px exact union and limit with the pinned row outside both prefixes`, async ({ page }) => {
    await open(page, "cutoff", width);
    const region = factory(page);
    await expect(region.getByRole("heading")).toHaveText("Factory runs · 206");
    await expect(region.getByText("Showing 50 of 206")).toBeVisible();
    const rows = region.getByRole("link");
    await expect(rows).toHaveCount(50);
    await expect(rows.first()).toHaveAccessibleName(/^checks 1,/);
    await expect(rows.last()).toHaveAccessibleName(/^active 25,/);
    expect(await feed(page)).toEqual([
      activeQuery, { ...activeQuery, cursor: "50" }, { ...activeQuery, cursor: "100" },
      checksQuery, { ...checksQuery, cursor: "50" }, { ...checksQuery, cursor: "100" },
    ]);
    await expectNoSideScroll(page);
  });
}

test("initial checks failure exposes Retry without publishing active-only data", async ({ page }) => {
  await open(page, "initial-error");
  const region = page.getByRole("region", { name: "Active runs", exact: true });
  await expect(region.getByRole("heading")).toHaveText("Active runs");
  await expect(region.getByText(/Could not load active runs: Checks runs did not answer/)).toBeVisible();
  await expect(region.getByRole("link")).toHaveCount(0);
  await expect(region.getByText("No factory runs yet.")).toHaveCount(0);
  await expect(region.getByRole("button", { name: "All runs", exact: true })).toBeVisible();
  await expectNoSideScroll(page);
  await region.getByRole("button", { name: "Retry" }).click();
  await expect(checksRow(page)).toBeVisible();
  expect(await feed(page)).toEqual([activeQuery, checksQuery, activeQuery, checksQuery]);
});

test("initial checks failure lets the user open All runs", async ({ page }) => {
  await open(page, "initial-error");
  const region = page.getByRole("region", { name: "Active runs", exact: true });
  await expect(region.getByText(/Could not load active runs: Checks runs did not answer/)).toBeVisible();
  await expect(region.getByRole("link")).toHaveCount(0);
  await snapshot(page, region, "checks-error");
  await region.getByRole("button", { name: "All runs", exact: true }).click();
  const all = page.getByRole("region", { name: "All runs", exact: true });
  await expect(all.getByRole("heading")).toHaveText("All runs · 3");
  await expect(all.getByRole("link")).toHaveCount(3);
  expect(await feed(page)).toEqual([activeQuery, checksQuery, activeQuery]);
});

test("a failed refresh retains the last combined value for that scope and mode", async ({ page }) => {
  await open(page);
  const region = factory(page);
  await expect(checksRow(page)).toBeVisible();
  await trigger(page, "fail");
  await expect(region.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(checksRow(page)).toBeVisible();
  await expect(region.getByRole("heading")).toHaveText("Factory runs · 4");
  await region.getByRole("button", { name: "Retry" }).click();
  await expect(region.getByRole("button", { name: "Retry" })).toHaveCount(0);
  expect(await feed(page)).toEqual([activeQuery, checksQuery, activeQuery, checksQuery, activeQuery, checksQuery]);
});

test("switching scope while checks are held never publishes the old factory result", async ({ page }) => {
  await open(page);
  await expect(checksRow(page)).toBeVisible();
  await trigger(page, "hold");
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect.poll(async () => (await feed(page)).length).toBe(4);
  await setFocus(page, "other");
  await expect(factory(page).getByRole("link")).toHaveAccessibleName("#88 Other project checks, support, Support › QA, Round 2 of 2, waiting on checks, 3 h");
  await trigger(page, "release");
  await expect(factory(page).getByRole("heading")).toHaveText("Factory runs · 1");
  await expect(factory(page).getByText(title)).toHaveCount(0);
  expect((await feed(page)).slice(4)).toEqual([{ ...activeQuery, projectId: "other-project" }, { ...checksQuery, projectId: "other-project" }]);
  await setFocus(page, "none");
  const before = (await requests(page)).length;
  await expect(page.getByText(/No project is focused/)).toBeVisible();
  await expect(factory(page)).toHaveCount(0);
  expect(await requests(page)).toHaveLength(before);
});

test("switching to All runs while checks are held discards the obsolete Factory read", async ({ page }) => {
  await open(page);
  await expect(checksRow(page)).toBeVisible();
  await trigger(page, "hold");
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect.poll(async () => (await feed(page)).length).toBe(4);
  await factory(page).getByRole("button", { name: "All runs", exact: true }).click();
  const all = page.getByRole("region", { name: "All runs" });
  await expect(all.getByRole("heading")).toHaveText("All runs · 3");
  await trigger(page, "release");
  await expect(all.getByRole("link")).toHaveCount(3);
  await expect(all.getByText("waiting on checks")).toHaveCount(0);
  expect(await feed(page)).toEqual([activeQuery, checksQuery, activeQuery, checksQuery, activeQuery]);
});

test("All runs is active-only and non-factory row names are unchanged", async ({ page }) => {
  await open(page);
  await expect(checksRow(page)).toBeVisible();
  await factory(page).getByRole("button", { name: "All runs", exact: true }).click();
  const all = page.getByRole("region", { name: "All runs" });
  await expect(all.getByRole("heading")).toHaveText("All runs · 3");
  await expect(all.getByText("waiting on checks")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: /^Runs\s*4$/ })).toBeVisible();
  expect(await feed(page)).toEqual([activeQuery, checksQuery, activeQuery]);
  await openSidebar(page, { scenario: "runs-all" });
  await factory(page).getByRole("button", { name: "All runs", exact: true }).click();
  const oneOff = all.getByRole("link", { name: /Review keyboard navigation/ });
  await expect(oneOff).toBeVisible();
  expect(await oneOff.getAttribute("aria-label")).toBeNull();
  await snapshot(page, all, "all-one-off-480-dark");
});

test("closed checks wins active-to-checks overlap, then one global event updates both mounted views", async ({ page, context }) => {
  const report = await context.newPage();
  await Promise.all([open(page, "transition"), openRun(report, checksId, "dark", SIDEBAR_NOW)]);
  const header = report.getByRole("banner");
  const region = factory(page);
  await expect(header.getByText("waiting on checks")).toBeVisible();
  await expect(checksRow(page)).toHaveCount(1);
  await expect(region.getByRole("heading")).toHaveText("Factory runs · 4");
  await expect(region.getByRole("link")).toHaveCount(4);
  const beforeSidebar = await feed(page);
  const beforeReport = await detailRequests(report);
  expect(beforeSidebar).toEqual([activeQuery, checksQuery]);
  expect(beforeReport).toEqual([{ runId: checksId }]);
  await Promise.all([trigger(page, "settle"), trigger(report, "settle")]);
  await expect(checksRow(page)).toHaveCount(0);
  await expect(region.getByRole("heading")).toHaveText("Factory runs · 3");
  await expect(header.getByText("waiting on checks")).toHaveCount(0);
  await expect(header.getByText("Closed", { exact: true })).toBeVisible();
  await expect(header.getByText("#46", { exact: true })).toBeVisible();
  await expect(header.getByText("Support › QA", { exact: true })).toBeVisible();
  await expect(header.getByText("Round 2 of 2", { exact: true })).toBeVisible();
  expect((await feed(page)).slice(beforeSidebar.length)).toEqual([activeQuery, checksQuery]);
  expect((await detailRequests(report)).slice(beforeReport.length)).toEqual([{ runId: checksId }]);
});
