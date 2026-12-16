import { expect, test } from "@playwright/test";
import type { BoardScenario } from "../../dev/board-fixtures";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

for (const width of BOARD_WIDTHS) {
  test(`activity filters and item controls at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "activity", scenario: "board" as BoardScenario, width });
    const activity = page.getByRole("region", { name: "Activity" });
    await expect(activity.getByRole("heading", { name: "Factory events" })).toBeVisible();
    await expect(activity.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(activity.getByRole("button", { name: "Decisions" })).toHaveCount(0);
    await expect(activity).not.toContainText(/Jev|approval-granted|\bheld\b/);
    await expect(activity.getByRole("button", { name: /routed to Development/ })).toBeVisible();
    await expect(activity.getByText("Factory paused", { exact: true })).toBeVisible();
    await expect(activity.getByRole("button", { name: /Factory paused/ })).toHaveCount(0);
    await expect(activity.getByText("Who uses this part", { exact: true })).toHaveCount(1);
    await expect(activity.getByText("All flows (68)", { exact: true })).toBeVisible();
    expect(await activity.locator(".r-matrix-wrap").evaluate((matrix) => matrix.scrollWidth - matrix.clientWidth)).toBeLessThanOrEqual(0);
    await expectLook(page, activity, [`activity-${width}.png`]);
    await activity.getByRole("button", { name: "Show only #1" }).first().click();
    await expect(activity.getByRole("button", { name: "Show every item" })).toHaveText("Only #1 ✕");
    await activity.getByRole("button", { name: "Commands", exact: true }).click();
    await expect(activity.getByRole("button", { name: "Commands", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(activity.getByText("Nothing here for this filter yet.")).toBeVisible();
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

test("refresh bridges a multipage burst and updates destinations on already-loaded rows", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "activity-empty" });
  await expect(page.getByText("No factory activity yet.")).toBeVisible();
  await page.evaluate(() => {
    const bridge = window.orca.plugin;
    const request = bridge.request.bind(bridge);
    const id = (slot: number) => `2026-12-${String(slot).padStart(6, "0")}`;
    let head = 0;
    bridge.request = ((name: string, input: { before?: string; through?: string; limit?: number }) => {
      if (name !== "api.boardActivity") return request(name, input);
      const latest = input.before ? Number(input.before.slice(8)) - 1 : ++head === 1 ? 110 : 298 + head;
      const floor = input.through ? Number(input.through.slice(8)) : 1;
      const slots = Array.from({ length: Math.min(input.limit ?? 50, latest - floor + 1) }, (_, index) => latest - index);
      const rows = slots.map((slot) => ({ id: id(slot), at: "2026-12-08T16:00:00Z", kind: "command", filter: "command", text: `Event ${slot}`, meta: "", actor: "user", itemId: null, itemLabel: null, runId: null,
        target: slot === 50 && head === 1 ? { tab: "inbox" } : null }));
      return Promise.resolve({ rows, nextBefore: slots.at(-1)! > 1 ? id(slots.at(-1)!) : null, count: null, item: null });
    }) as typeof bridge.request;
  });
  const refresh = page.locator(".fb-header").getByRole("button", { name: "Refresh", exact: true });
  await refresh.click();
  await expect(page.getByText("Event 61", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Load older events" }).click();
  await expect(page.getByRole("button", { name: "Command Event 50", exact: true })).toBeVisible();
  const rows = page.locator(".activity-copy strong");
  for (const latest of [300, 301, 302]) {
    await refresh.click();
    await expect(rows).toHaveText(Array.from({ length: latest - 10 }, (_, i) => `Event ${latest - i}`));
  }
  await expect(page.getByRole("button", { name: "Command Event 50", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Load older events" }).click();
  await expect(rows).toHaveText(Array.from({ length: 302 }, (_, i) => `Event ${302 - i}`));
});

test("Back reopens the filtered feed at its loaded scroll position", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "board" });
  await page.evaluate(() => {
    const bridge = window.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = ((name: string, input: { filter?: string; before?: string }) => {
      if (name !== "api.boardActivity" || input.filter !== "command") return request(name, input);
      const rows = Array.from({ length: 25 }, (_, i) => {
        const slot = (input.before ? 25 : 50) - i;
        return { id: `2026-12-${String(slot).padStart(6, "0")}`, at: "2026-12-08T16:00:00Z", kind: "command", filter: "command",
          text: `Command ${slot}`, meta: "", actor: "user", itemId: null, itemLabel: null, runId: null,
          target: slot === 20 ? { tab: "inbox" } : null };
      });
      return Promise.resolve({ rows, nextBefore: input.before ? null : "2026-12-000026", count: null, item: null });
    }) as typeof bridge.request;
  });
  await page.getByRole("button", { name: "Commands", exact: true }).click();
  await page.getByRole("button", { name: "Load older events" }).click();
  const list = page.locator(".activity-list");
  const link = page.getByRole("button", { name: /Command 20/ });
  await link.scrollIntoViewIfNeeded();
  const before = await list.evaluate((element) => element.scrollTop);
  expect(before).toBeGreaterThan(600);
  await link.click();
  await page.getByRole("button", { name: "Back to Activity" }).click();
  await expect(page.getByRole("button", { name: "Commands", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(link).toBeInViewport();
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(before);
});

test("Back keeps unscrolled older events without replaying them after filter changes", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "activity-empty" });
  await expect(page.getByText("No factory activity yet.")).toBeVisible();
  await page.evaluate(() => {
    const bridge = window.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = ((name: string, input: { filter?: string; before?: string }) => {
      if (name !== "api.boardActivity" || input.filter !== "command") return request(name, input);
      const slot = input.before ? 1 : 2;
      return Promise.resolve({
        rows: [{ id: `2026-12-00000${slot}`, at: "2026-12-08T16:00:00Z", kind: "command", filter: "command",
          text: slot === 2 ? "Recent command" : "Older command", meta: "", target: slot === 2 ? { tab: "inbox" } : null }],
        nextBefore: input.before ? null : "2026-12-000002", count: null, item: null,
      });
    }) as typeof bridge.request;
  });
  const commands = page.getByRole("button", { name: "Commands", exact: true });
  const older = page.getByRole("button", { name: "Load older events" });
  const recent = page.getByRole("button", { name: "Command Recent command", exact: true });
  await commands.click();
  await older.click();
  await expect(page.getByText("Older command", { exact: true })).toBeVisible();
  expect(await page.locator(".activity-list").evaluate((list) => list.scrollTop)).toBe(0);
  await recent.click();
  await page.getByRole("button", { name: "Back to Activity" }).click();
  await expect(page.getByText("Older command", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "All", exact: true }).click();
  await expect(page.getByText("No factory activity yet.")).toBeVisible();
  await commands.click();
  await expect(older).toBeVisible();
  await expect(page.getByText("Older command", { exact: true })).toHaveCount(0);
});

test("keyboard picker opens, pages, selects a delegation, and closes on Escape", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "board" });
  const picker = page.getByRole("button", { name: /Pick a run/ });
  await picker.press("Enter");
  await expect(page.getByRole("menuitem", { name: /#36 Rebrand Ensemble to Conductor/ })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(picker).toBeFocused();
  await picker.press("ArrowUp");
  const more = page.getByRole("menuitem", { name: "Load more" });
  await expect(more).toBeFocused();
  await more.press("Enter");
  await expect(more).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: /#52 Dark mode for the settings page/ })).toBeFocused();
  const ended = page.getByRole("menuitem", { name: /#53 Start team runs from an approved plan, without chat confirmation.*Ended/ });
  await page.keyboard.press("ArrowDown");
  await expect(ended).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(picker).toBeFocused();
  await expect(page.getByRole("button", { name: /#53 Start team runs from an approved plan, without chat confirmation →/ })).toBeVisible();
  await expect(page.getByRole("button", { name: "Task split 3", exact: true })).toBeVisible();
  await picker.press("ArrowDown");
  await page.getByRole("menuitem", { name: /#52 Dark mode for the settings page/ }).click();
  await expect(page.getByText("No data flow yet.")).toBeVisible();
});

test("the handoff link follows a selected run when it ends", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "board" });
  const link = page.getByRole("button", { name: /#36 Rebrand Ensemble to Conductor →/ });
  await expect(link).toBeVisible();
  await page.evaluate(() => {
    const bridge = window.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = (async (name: string, input: { runId?: string }) => {
      const result = await request<Record<string, unknown> | null>(name, input);
      return name === "api.boardRunDetail" && input.runId === "second" && result
        ? { ...result, status: "closed", title: "Now ended" } : result;
    }) as typeof bridge.request;
  });
  await page.locator(".fb-header").getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByRole("button", { name: /Now ended →/ }).click();
  await expect(page.getByRole("region", { name: "Archive" })).toBeVisible();
});

test("loading, no events, and no run have distinct states", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "activity-loading", feature: "activity" });
  await expect(page.getByRole("status").filter({ hasText: "Loading activity" })).toBeVisible();
  await openBoardPage(page, { tab: "activity", scenario: "activity-empty", feature: "activity" });
  await expect(page.getByText("No factory activity yet.")).toBeVisible();
  await expect(page.getByText("No run to show hand-offs for yet.")).toBeVisible();
});

test("feed failures retry without erasing the loaded page", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "activity-error", feature: "activity" });
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Could not load activity: The event log is locked.");
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Factory paused", { exact: true })).toBeVisible();
  await openBoardPage(page, { tab: "activity", scenario: "activity-older-error", feature: "activity" });
  await page.getByRole("button", { name: "Load older events" }).click();
  await expect(alert).toContainText("Could not load older events: The event log is locked.");
  await expect(page.getByText("Factory paused", { exact: true })).toBeVisible();
  await alert.getByRole("button", { name: "Retry" }).click();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Load older events" })).toHaveCount(0);
});

test("refresh clears the older retry if the feed now ends at the head", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "activity-older-error", feature: "activity" });
  await page.getByRole("button", { name: "Load older events" }).click();
  const alert = page.getByRole("alert");
  await expect(alert).toContainText("Could not load older events: The event log is locked.");
  await page.evaluate(() => {
    const bridge = window.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = ((name: string, input: unknown) => name !== "api.boardActivity" ? request(name, input) :
      Promise.resolve({ rows: [], nextBefore: null, count: null, item: null })) as typeof bridge.request;
  });
  await page.locator(".fb-header").getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(page.getByText("No factory activity yet.")).toBeVisible();
  await expect(alert).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Load older events" })).toHaveCount(0);
});

test("long event text wraps at the narrow layout", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "activity-long-text", feature: "activity", width: 800 });
  await expect(page.getByRole("button", { name: /Long unbroken label/ })).toBeVisible();
  await expectNoSideScroll(page);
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
  await expect(handoffs.getByRole("button", { name: /#52 Dark mode for the settings page →/ })).toBeVisible();
  await page.evaluate(() => {
    const host = window as unknown as { __boardFixture: { setScope(all: boolean): void } };
    host.__boardFixture.setScope(false);
  });
  await expect(handoffs.locator(".r-page")).toHaveCount(0);
  await expect(handoffs.getByRole("button", { name: /#52 Dark mode for the settings page →/ })).toHaveCount(0);
});
