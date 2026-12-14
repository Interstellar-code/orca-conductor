import { expect, test } from "@playwright/test";
import type { BoardScenario } from "../../dev/board-fixtures";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectNoSideScroll } from "./harness";

for (const width of BOARD_WIDTHS) {
  test(`activity filters and item controls at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "activity", scenario: "board" as BoardScenario, width });
    const activity = page.getByRole("region", { name: "Activity" });
    await expect(activity.getByRole("heading", { name: "Factory events" })).toBeVisible();
    await expect(activity.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(activity.getByRole("button", { name: "Decisions" })).toHaveCount(0);
    await expect(activity).not.toContainText(/Jev|approval-granted|\bheld\b/);
    await activity.getByRole("button", { name: "Commands", exact: true }).click();
    await expect(activity.getByRole("button", { name: "Commands", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(() => page.evaluate(() => (window as unknown as { __boardRequests: { name: string; input: { filter?: string } }[] }).__boardRequests.some((request) => request.name === "api.boardActivity" && request.input.filter === "command"))).toBe(true);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}

test("an empty scanned page can continue to older events", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "older" as BoardScenario });
  const older = page.getByRole("button", { name: "Load older events" });
  await expect(older).toBeVisible();
  await older.click();
  await expect(older).toBeVisible();
});

test("refresh preserves events displaced across the loaded page boundary", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "board" as BoardScenario });
  await page.evaluate(() => {
    const host = window as unknown as { orca: { plugin: { request(name: string, input: { before?: string }): Promise<unknown> } } };
    const bridge = host.orca.plugin;
    const request = bridge.request.bind(bridge);
    let head = 0;
    const row = (id: string) => ({ id, at: "2026-12-08T16:00:00Z", kind: "command", filter: "command", text: `Event ${id}`, meta: "", actor: "user", itemId: null, itemLabel: null, runId: null, target: null });
    bridge.request = (name: string, input: { before?: string }) => {
      if (name !== "api.boardActivity") return request(name, input);
      const ids = input.before ? ["c", "d"] : ++head === 1 ? ["a", "b", "c"] : ["new", "a", "b"];
      return Promise.resolve({ rows: ids.map(row), nextBefore: input.before ? null : "c", count: null, item: null });
    };
  });
  const refresh = page.locator(".fb-header").getByRole("button", { name: "Refresh", exact: true });
  await refresh.click();
  await expect(page.getByText("Event c", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Load older events" }).click();
  await expect(page.getByText("Event d", { exact: true })).toBeVisible();
  await refresh.click();
  await expect(page.getByText("Event new", { exact: true })).toBeVisible();
  await expect(page.getByText("Event c", { exact: true })).toHaveCount(1);
  await expect(page.getByText("Event d", { exact: true })).toHaveCount(1);
});

test("a deep-linked handoff is shown only after a read in the current scope", async ({ page }) => {
  await openBoardPage(page, { production: true });
  await page.evaluate(() => {
    const host = window as unknown as {
      orca: { plugin: { request(name: string, input: Record<string, unknown>): Promise<unknown> } };
      __boardFixture: { setScope(all: boolean): void; routeTo(route: { tab: string; run: string }): void };
    };
    const bridge = host.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = (name: string, input: Record<string, unknown>) => {
      if (name === "api.runs") return Promise.resolve({ entries: [], total: 0, nextCursor: null });
      if (name === "api.boardRunDetail") return input.allProjects ? request("api.runDetail", input) : Promise.resolve(null);
      return request(name, input);
    };
    host.__boardFixture.setScope(true);
    host.__boardFixture.routeTo({ tab: "activity", run: "first" });
  });
  const handoffs = page.locator(".activity-handoffs");
  await expect(handoffs.locator(".r-page")).toBeVisible();
  await page.evaluate(() => {
    const host = window as unknown as { __boardFixture: { setScope(all: boolean): void } };
    host.__boardFixture.setScope(false);
  });
  await expect(handoffs.locator(".r-page")).toHaveCount(0);
});
