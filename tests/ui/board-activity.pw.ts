import { expect, test } from "@playwright/test";
import type { BoardScenario } from "../../dev/board-fixtures";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

test("run-scoped commands include itemless events and count all run activity", async ({ page }) => {
  const errors = await openBoardPage(page, { scenario: "runcmd-activity-row" as BoardScenario, tab: "activity", feature: "activity" });
  const activity = page.getByRole("region", { name: "Activity" });
  await expect(activity.getByRole("heading", { name: "Activity for this run · 1" })).toBeVisible();
  await expect(activity.getByRole("button", { name: "Commands", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(activity.getByText("unit passed · exit 0 · 52s", { exact: true })).toBeVisible();
  await expect(activity.getByText("R08D3B5E2 · run by you from Runs", { exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const host = window as unknown as { __boardRequests: { name: string; input: { runId?: string; filter?: string; itemId?: string } }[] };
    return host.__boardRequests.some(({ name, input }) =>
      name === "api.boardActivity" && input.runId === "R08D3B5E2" && input.filter === "command" && !input.itemId);
  })).toBe(true);
  await activity.getByRole("button", { name: "Show activity for all runs" }).click();
  await expect(activity.getByRole("heading", { name: "Factory events" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const host = window as unknown as { __boardRequests: { name: string; input: { runId?: string } }[] };
    return host.__boardRequests.some(({ name, input }) => name === "api.boardActivity" && !input.runId);
  })).toBe(true);
  expect(errors).toEqual([]);
});

test("choosing a handoff run does not filter project activity", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "board" });
  const activity = page.getByRole("region", { name: "Activity" });
  await activity.getByRole("button", { name: /Pick a run/ }).click();
  await page.getByRole("menuitem", { name: /#52 Dark mode for the settings page/ }).click();
  await expect(activity.getByText("No hand-offs in this run yet", { exact: true })).toBeVisible();
  await expect(activity.getByRole("heading", { name: "Factory events" })).toBeVisible();
  await expect(activity.getByText("Factory paused", { exact: true })).toBeVisible();
  await expect(activity.getByRole("button", { name: "Show activity for all runs" })).toHaveCount(0);
});

for (const theme of ["dark", "light"] as const) for (const width of BOARD_WIDTHS) {
  for (const [scenario, text, absent] of [
    ["stage-skill-warned", "Started Build with skills not installed on this Mac: codegraph", "could not check OMP"],
    ["stage-skill-unchecked", "Started Build; could not check OMP", "skills not installed on this Mac"],
  ] as const) {
    test(`${scenario} activity at ${width}px in ${theme}`, async ({ page }) => {
      const errors = await openBoardPage(page, { tab: "activity", feature: "activity", scenario, width, theme });
      const activity = page.getByRole("region", { name: "Activity" });
      await expect(activity.getByText(text, { exact: true })).toBeVisible();
      await expect(activity).not.toContainText(absent);
      await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
      await expectNoSideScroll(page);
      const ref = `f19-${scenario}-${width}-${theme}`;
      await expect(activity).toMatchAriaSnapshot({ name: `${ref}.aria.yml` });
      await expectLook(page, activity, `${ref}.png`);
      expect(errors).toEqual([]);
    });
  }
}

test("M5 stall-rows targets the run but quiet edges are information only", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "activity", feature: "activity", scenario: "stall-rows", production: true });
  const activity = page.getByRole("region", { name: "Activity" });
  const nudge = activity.getByRole("button", { name: /Stall watch nudged bug-fix/ });
  const edges = ["Quiet hours began: nothing new starts until 07:00", "Quiet hours ended: held work starts"];
  await expect(nudge).toBeVisible();
  await expect(activity).toContainText("#40 · no progress for 15 min after the e2e failure");
  await expect(activity).not.toContainText(/Jev|Daily digest/);
  await expect(activity).toMatchAriaSnapshot({ name: "stall-rows.aria.yml" });
  await expectLook(page, activity, ["activity-stall-rows.png"]);
  for (const width of BOARD_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoSideScroll(page);
  }
  await activity.getByRole("button", { name: "Conductor", exact: true }).click();
  for (const edge of edges) {
    await expect(activity.getByText(edge, { exact: true })).toBeVisible();
    await expect(activity.getByRole("button", { name: new RegExp(edge) })).toHaveCount(0);
  }
  await expect(nudge).toHaveCount(0);
  await activity.getByRole("button", { name: "Automations", exact: true }).click();
  for (const edge of edges) await expect(activity.getByText(edge, { exact: true })).toHaveCount(0);
  await nudge.click();
  await expect(page.getByRole("navigation", { name: "Factory views" }).getByRole("button", { name: "Runs", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("heading", { name: /Fork inventory fields still talk about rebasing/ })).toBeVisible();
  expect(errors).toEqual([]);
});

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
    const runHeading = activity.getByRole("button", { name: "#36 Rebrand Ensemble to Conductor →", exact: true });
    await expect(runHeading).toBeVisible();
    await expect(runHeading).toHaveAttribute("title", "#36 Rebrand Ensemble to Conductor");
    await expect(activity.getByText("All flows (68)", { exact: true })).toBeVisible();
    expect(await activity.locator(".r-matrix-wrap").evaluate((matrix) => matrix.scrollWidth - matrix.clientWidth)).toBeLessThanOrEqual(0);
    await expectLook(page, activity, [`activity-${width}.png`]);
    await activity.getByRole("button", { name: "Show only #1" }).first().click();
    await expect(activity.getByRole("button", { name: "Show every item" })).toHaveText("Only #1 ✕");
    await activity.getByRole("button", { name: "Commands", exact: true }).click();
    await expect(activity.getByRole("button", { name: "Commands", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(activity.getByText("No command events for #1", { exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __boardRequests: { name: string; input: { filter?: string } }[] }).__boardRequests.some((request) => request.name === "api.boardActivity" && request.input.filter === "command"))).toBe(true);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}

 test("activity loaded in light theme", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "board", width: 1400, theme: "light" });
  const activity = page.getByRole("region", { name: "Activity" });
  await expect(activity.getByText("All flows (68)", { exact: true })).toBeVisible();
  await expectLook(page, activity, ["activity-1400-light.png"]);
});

 test("empty filters can be cleared independently", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "board" });
  const activity = page.getByRole("region", { name: "Activity" });
  await activity.getByRole("button", { name: "Commands", exact: true }).click();
  await expect(activity.getByText("Factory command started", { exact: true })).toBeVisible();
  await activity.getByRole("button", { name: "All", exact: true }).click();
  await expect(activity.getByRole("button", { name: "All", exact: true })).toHaveAttribute("aria-pressed", "true");
  await activity.getByRole("button", { name: "Show only #1" }).first().click();
  await activity.getByRole("button", { name: "GitHub", exact: true }).click();
  await expect(activity.getByText("No GitHub events for #1", { exact: true })).toBeVisible();
  await activity.locator(".activity-empty").getByRole("button", { name: "Show every item", exact: true }).click();
  await expect(activity.getByRole("button", { name: "GitHub", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(activity.getByText("#4 labeled factory", { exact: true })).toBeVisible();
  await activity.getByRole("button", { name: "All", exact: true }).click();
  await activity.getByRole("button", { name: "Show only #1" }).first().click();
  await activity.getByRole("button", { name: "GitHub", exact: true }).click();
  await activity.getByRole("button", { name: "Show all events" }).click();
  await expect(activity.getByRole("button", { name: "Show every item" })).toHaveText("Only #1 ✕");
  await expect(activity.getByText("#1 routed to Development", { exact: true })).toBeVisible();
  await activity.getByRole("button", { name: "Show every item" }).click();
  await expect(activity.getByText("#4 labeled factory", { exact: true })).toBeVisible();
});

 test("an empty You filter has its own wording", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "activity-empty" });
  await page.getByRole("button", { name: "Commands", exact: true }).click();
  await expect(page.getByText("No command events yet", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Show all events" }).click();
  await page.getByRole("button", { name: "You", exact: true }).click();
  await expect(page.getByText("No events from you yet", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Show all events" }).click();
  await expect(page.getByText("No factory activity yet", { exact: true })).toBeVisible();
});

 test("an item with no events explains what is missing", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "board" });
  await page.evaluate(() => {
    const bridge = window.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = (async (name: string, input: { itemId?: string }) => {
      const result = await request<Record<string, unknown>>(name, input);
      return name === "api.boardActivity" && input.itemId ? { ...result, rows: [], nextBefore: null } : result;
    }) as typeof bridge.request;
  });
  await page.getByRole("button", { name: "Show only #1" }).first().click();
  await expect(page.getByText("No events for #1", { exact: true })).toBeVisible();
  await page.locator(".activity-empty").getByRole("button", { name: "Show every item", exact: true }).click();
});

test("an empty scanned page can continue to older events", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "older" as BoardScenario });
  const older = page.getByRole("button", { name: "Load older events" });
  await page.getByRole("button", { name: "GitHub", exact: true }).click();
  await expect(page.getByText("No matches in the newest events", { exact: true })).toBeVisible();
  await expect(older).toBeVisible();
  await older.click();
  await expect(older).toBeVisible();
});

test("refresh bridges a multipage burst and updates destinations on already-loaded rows", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "activity-empty" });
  await expect(page.getByText("No factory activity yet", { exact: true })).toBeVisible();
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
  await expect(page.getByText("No factory activity yet", { exact: true })).toBeVisible();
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
  await expect(page.getByText("No factory activity yet", { exact: true })).toBeVisible();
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
  await expect(page.getByText("No hand-offs in this run yet", { exact: true })).toBeVisible();
  await expect(page.getByText("They show here as the team works.")).toBeVisible();
  await expect(page.locator(".activity-handoffs .r-matrix-wrap")).toHaveCount(0);
});

 test("event and active run links return to Activity", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "board" });
  await page.getByRole("button", { name: /#1 routed to Development/ }).click();
  await expect(page.getByRole("region", { name: "Workstreams" })).toBeVisible();
  await page.getByRole("button", { name: "Back to Activity" }).click();
  await page.getByRole("button", { name: /#36 Rebrand Ensemble to Conductor →/ }).click();
  await expect(page.getByRole("region", { name: "Runs" })).toBeVisible();
  await page.getByRole("button", { name: "Back to Activity" }).click();
  await expect(page.getByRole("heading", { name: "Factory events" })).toBeVisible();
});

test("a missing selected run and an ended run without hand-offs explain their state", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "board" });
  const handoffs = page.locator(".activity-handoffs");
  await page.evaluate(() => {
    const host = window as unknown as { __boardFixture: { navigate(route: { tab: string; run: string }): void } };
    host.__boardFixture.navigate({ tab: "activity", run: "missing" });
  });
  await expect(handoffs.getByText("This run is no longer stored", { exact: true })).toBeVisible();
  await expect(handoffs.getByText("Pick another run above.", { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const bridge = window.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = (async (name: string, input: { runId?: string }) => {
      const result = await request<Record<string, unknown> | null>(name, input);
      return name === "api.boardRunDetail" && input.runId === "ended" && result ? { ...result, events: [] } : result;
    }) as typeof bridge.request;
  });
  await handoffs.getByRole("button", { name: /Pick a run/ }).click();
  await page.getByRole("menuitem", { name: "Load more" }).click();
  await page.getByRole("menuitem", { name: /#53 Start team runs/ }).click();
  await expect(handoffs.getByText("No hand-offs in this run yet", { exact: true })).toBeVisible();
  await expect(handoffs.getByText("This run ended without any.", { exact: true })).toBeVisible();
  await expect(handoffs.locator(".r-chips, .r-matrix-wrap")).toHaveCount(0);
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
  await page.getByRole("button", { name: "Back to Activity" }).click();
  await expect(page.getByRole("heading", { name: "Factory events" })).toBeVisible();
});

test("loading, no events, and no run have distinct states", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", scenario: "activity-loading", feature: "activity" });
  await expect(page.getByRole("status").filter({ hasText: "Loading activity" })).toBeVisible();
  await openBoardPage(page, { tab: "activity", scenario: "activity-empty", feature: "activity" });
  await expect(page.getByText("No factory activity yet", { exact: true })).toBeVisible();
  await expect(page.getByText("Events show here when work is routed, an automation runs or you act.")).toBeVisible();
  await expect(page.getByText("No runs yet", { exact: true })).toBeVisible();
  await expect(page.getByText("Start a run from the Conductor sidebar. Its hand-offs show here.")).toBeVisible();
  await expectLook(page, page.getByRole("region", { name: "Activity" }), ["activity-no-runs-1400.png"]);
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
  await expect(page.getByText("No factory activity yet", { exact: true })).toBeVisible();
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

test("a failed Activity read shows the error banner with Retry", async ({ page }) => {
  await openBoardPage(page, { tab: "activity", feature: "activity", scenario: "activity-error" as BoardScenario });
  const error = page.getByRole("region", { name: "Activity" }).getByRole("alert");
  await expect(error).toHaveClass(/kit-banner error/);
  await expect(error.getByRole("button", { name: "Retry" })).toBeVisible();
});
