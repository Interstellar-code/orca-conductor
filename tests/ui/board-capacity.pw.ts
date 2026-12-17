import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { boardCapacityScenarios } from "../../dev/board-capacity-fixtures";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";
import { setup } from "./settings-review-setup";

const openCapacity = (page: Page) => page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Capacity", exact: true }).click();
const capacity = (page: Page) => page.getByRole("region", { name: "Capacity", exact: true });
const agents = (page: Page) => page.getByRole("region", { name: "Agents", exact: true });
const openAgents = (page: Page) => page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Agents", exact: true }).click();
const waiting = (page: Page) => page.getByRole("region", { name: "Waiting to start" });
const proposals = (page: Page) => page.evaluate(() => {
  const fixture = window as unknown as { __boardRequests: { name: string; input: unknown }[] };
  return fixture.__boardRequests.filter(({ name }) => name === "api.settingsReview").map(({ input }) => input);
});

async function reference(page: Page, name: string) {
  const body = page.locator("body");
  await expect(body).not.toContainText(/Ubuntu|Jev|Quiet hours|Team runs host|Conductor host/i);
  await expectNoSideScroll(page);
  await expect(body).toMatchAriaSnapshot({ name: `board-${name}.aria.yml` });
  await expectLook(page, body, `board-${name}.png`);
}

test("capacity surfaces a catalog project problem and recovers on Retry", async ({ page }) => {
  const errors = await openBoardPage(page, {
    tab: "settings", feature: "settings", scenario: "capacity-catalog-error", params: { catalogError: "project" },
  });
  await openCapacity(page);
  const panel = capacity(page);
  await expect(panel.getByRole("alert")).toContainText("Could not load workstreams: The team directory could not be read.");
  await expect(panel.getByRole("button", { name: /^Increase / })).toHaveCount(1);
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel.getByRole("alert")).toHaveCount(0);
  await expect(panel.getByRole("button", { name: /^Increase / })).toHaveCount(4);
  expect(errors).toEqual([]);
});

const waitRows: Record<string, string[]> = {
  "waiting-items": ["#82 Investigate a slow intake sweep", "#81 Keep filters after refresh"],
  "waiting-many": ["#82 Investigate a slow intake sweep", "#81 Keep filters after refresh", "#80 Check empty search", "#79 Document status badges", "#78 Fix a stale timestamp"],
  "waiting-workstream": ["#82 Investigate a slow intake sweep"],
  "waiting-agent": ["#82 Investigate a slow intake sweep"],
  "waiting-settings": ["#82 Keep filters after refresh"],
};

for (const width of BOARD_WIDTHS) {
  test(`agents at once at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "agents-at-once", width });
    await openAgents(page);
    const panel = agents(page);
    await expect(panel.getByRole("columnheader", { name: "At once" })).toBeVisible();
    const row = (name: string) => panel.getByRole("row").filter({ has: page.getByRole("rowheader", { name: new RegExp(`^${name}`) }) });
    for (const name of ["Claude", "Codex", "Gemini", "OpenCode", "OMP"]) {
      await expect(row(name).getByRole("button", { name: `Decrease ${name} at once` })).toBeVisible();
      await expect(row(name).getByRole("button", { name: "No cap" })).toBeVisible();
    }
    await expect(row("Claude").locator(".bs-stepper span")).toHaveText("6");
    await expect(row("Claude").getByRole("button", { name: "No cap" })).toHaveAttribute("aria-pressed", "true");
    await expect(row("Claude")).not.toContainText("Not saved");
    await expect(row("OMP").locator("td.muted").getByRole("button", { name: "Decrease OMP at once" })).toBeVisible();
    await expect(panel).toContainText("At once adds up to 9");
    await expect(panel).toContainText("counted across this Mac");
    await expect(panel).toContainText("checked when a stage starts");
    expect(await proposals(page)).toEqual([]);
    await reference(page, `agents-at-once-${width}`);
    await panel.getByRole("button", { name: "Capacity →" }).click();
    await expect(capacity(page)).toBeVisible();
    await capacity(page).getByRole("button", { name: "Agents →" }).click();
    await expect(agents(page)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`agents at once review and decline at ${width}px`, async ({ page, context }) => {
    test.setTimeout(60_000);
    const sidebar = await context.newPage();
    const env = await setup(page, sidebar, width);
    const path = join(env.root, ".conductor/factory.json");
    const card = sidebar.getByRole("region", { name: "Review settings change" });
    try {
      await openAgents(page);
      const panel = agents(page);
      const row = panel.getByRole("row").filter({ has: page.getByRole("rowheader", { name: /^Claude/ }) });
      const decrease = row.getByRole("button", { name: "Decrease Claude at once" });
      const noCap = row.getByRole("button", { name: "No cap" });
      await decrease.click();
      await expect(row.getByText("Not saved. Now: No cap")).toBeVisible();
      expect(await proposals(page)).toEqual([]);
      await expect(card).toHaveCount(0);
      await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
      await page.getByRole("button", { name: "Review changes" }).click();
      await expect(card).toBeVisible();
      expect(await proposals(page)).toEqual([{ projectId: "web", revision: expect.any(String), patches: [
        { path: ["agents", "claude", "atOnce"], value: 5 },
      ] }]);
      await expect(card.getByText("Agents › claude at once", { exact: true }).locator("..")).toContainText("No cap → 5");
      await expect(decrease).toBeDisabled();
      await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
      await reference(page, `agents-at-once-saving-${width}`);
      await card.getByRole("button", { name: "Confirm save" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
      expect(JSON.parse(await readFile(path, "utf8")).agents.claude.atOnce).toBe(5);

      await noCap.click();
      await expect(row.getByText("Not saved. Now: 5")).toBeVisible();
      await page.getByRole("button", { name: "Review changes" }).click();
      await expect(card).toBeVisible();
      expect((await proposals(page)).at(-1)).toEqual({ projectId: "web", revision: expect.any(String), patches: [
        { path: ["agents", "claude", "atOnce"], value: null },
      ] });
      await expect(card.getByText("Agents › claude at once", { exact: true }).locator("..")).toContainText("5 → No cap");
      await card.getByRole("button", { name: "Confirm save" }).click();
      await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
      expect(JSON.parse(await readFile(path, "utf8")).agents.claude.atOnce).toBeNull();

      const before = await readFile(path, "utf8");
      await decrease.click();
      await page.getByRole("button", { name: "Review changes" }).click();
      await expect(card).toBeVisible();
      await card.getByRole("button", { name: "Decline" }).click();
      await expect(page.getByRole("status").filter({ hasText: "You declined in the sidebar" })).toBeVisible();
      await expect(row.getByText("Not saved. Now: No cap")).toBeVisible();
      expect(await readFile(path, "utf8")).toBe(before);
      await reference(page, `agents-at-once-declined-${width}`);
    } finally { await env.close(); await sidebar.close(); }
  });

  for (const scenario of boardCapacityScenarios) test(`${scenario} at ${width}px`, async ({ page }) => {
    const tab = scenario.startsWith("capacity") ? "settings" : scenario.startsWith("waiting") ? "workstreams" : "overview";
    const errors = await openBoardPage(page, { tab, feature: tab, scenario, width });
    if (tab === "settings") {
      if (scenario === "capacity-file-damaged") {
        await expect(page.getByRole("region", { name: "Settings", exact: true }).getByRole("alert")).toContainText("The settings could not be read.");
        await expect(page.getByRole("button", { name: "Increase Items in flight" })).toHaveCount(0);
      } else {
        await openCapacity(page);
        const panel = capacity(page);
        const controls = panel.getByRole("button", { name: /^Increase / });
        if (scenario === "capacity-no-workstreams") {
          await expect(panel.getByText("This project has no workstreams yet.")).toBeVisible();
          await expect(controls).toHaveCount(1);
        } else if (scenario === "capacity-catalog-error") {
          await expect(panel.getByRole("alert")).toContainText("Could not load workstreams: The workstream catalog could not be read.");
          await expect(controls).toHaveCount(1);
          await expect(controls.first()).toHaveAccessibleName("Increase Items in flight");
          await expect(panel).not.toContainText("This project has no workstreams yet.");
        } else {
          await expect(controls).toHaveCount(scenario === "capacity-long-text" ? 11 : 4);
          await expect(panel.getByRole("button", { name: "Increase Development at once" })).toBeVisible();
          await expect(panel.getByRole("button", { name: "Increase Support at once" })).toBeVisible();
          await expect(panel.getByRole("button", { name: "Increase Docs at once" })).toBeVisible();
          await expect(panel.getByText(/The lowest limit wins:/)).toBeVisible();
          await expect(panel.getByText(scenario === "capacity-low" ? "6 of 2 slots" : "6 of 6 slots", { exact: true })).toBeVisible();
          if (scenario === "capacity-full") await expect(panel.getByText("3 of 3 slots", { exact: true })).toHaveCount(2);
          if (scenario === "capacity-low") {
            await expect(panel.getByText("0 means nothing new starts in Support.")).toBeVisible();
            await expect(panel.getByRole("button", { name: "Decrease Support at once" })).toBeDisabled();
            expect(await proposals(page)).toEqual([]);
          }
        }
      }
    } else if (tab === "workstreams") {
      const rail = waiting(page);
      if (scenario === "waiting-unavailable") {
        await expect(rail.getByText("Could not read what waits to start")).toBeVisible();
        await expect(rail.getByRole("list")).toHaveCount(0);
        await expect(page.getByRole("group", { name: "Workstream flow", exact: true })).toBeVisible();
      } else {
        const rows = rail.getByRole("listitem");
        await expect(rows.locator("strong")).toHaveText(waitRows[scenario]!);
        await expect(rail.getByRole("button").or(rail.getByRole("link"))).toHaveCount(0);
        const reason = scenario === "waiting-agent" ? "Waiting for a free Claude session (3 of 3 at once)"
          : scenario === "waiting-workstream" ? "Waiting for a free slot (1 of 1 slots)"
          : scenario === "waiting-settings" ? "Waiting: factory.json cannot be read" : "Waiting for a free slot (2 of 2 slots)";
        await expect(rail.getByText(reason, { exact: true })).toHaveCount(waitRows[scenario]!.length);
        await expect(rows.first()).toContainText(scenario === "waiting-settings" ? "Development" : "Support");
        if (scenario === "waiting-many") await expect(rail.getByText("+2 more", { exact: true })).toBeVisible();
        if (scenario === "waiting-agent" || scenario === "waiting-workstream") {
          await expect(page.getByRole("region", { name: "Pending hand-offs" })).toHaveCount(0);
          await expect(page.getByRole("complementary", { name: "Running now" }).getByRole("button", { name: new RegExp(`#53 Build feature.*${reason.split(" (")[0]}`) })).toContainText(reason);
          await expect(page.getByText(/Waiting for capacity in/)).toHaveCount(0);
        }
        if (scenario === "waiting-settings") {
          const error = page.getByRole("alert").filter({ hasText: "Could not load workstreams" });
          await expect(error.getByRole("button", { name: "Retry" })).toBeVisible();
          await expect(page.getByRole("group", { name: "Workstream flow", exact: true })).toHaveCount(0);
          const handoffs = page.getByRole("region", { name: "Pending hand-offs" }).getByRole("listitem");
          await expect(handoffs).toHaveCount(1);
          await expect(handoffs).toContainText("#53 Build feature");
          await expect(handoffs).toContainText("Support");
          await expect(handoffs).toContainText(reason);
        }
      }
    } else {
      const header = page.locator(".fb-header"), strip = page.locator(".fb-strip");
      if (scenario === "slots" || scenario === "slots-all-projects") {
        const text = scenario === "slots" ? "6 of 6 slots" : "9 of 12 slots";
        await expect(header.getByText(text, { exact: true })).toBeVisible();
        await expect(strip.getByText(text, { exact: true })).toBeVisible();
      } else {
        await expect(header.getByText("6 in flight", { exact: true })).toBeVisible();
        await expect(strip.getByText("6 items", { exact: true })).toBeVisible();
        await expect(page.locator("body")).not.toContainText(/slots|capacity unavailable/i);
      }
    }
    await reference(page, `${scenario}-${width}`);
    expect(errors).toEqual([]);
    if (scenario === "capacity-catalog-error") {
      const panel = capacity(page);
      await panel.getByRole("button", { name: "Retry" }).click();
      await expect(panel.getByRole("alert")).toHaveCount(0);
      await expect(panel.getByRole("button", { name: "Increase Development at once" })).toBeVisible();
      await expect(panel.getByRole("button", { name: "Increase Support at once" })).toBeVisible();
      await expect(panel.getByRole("button", { name: "Increase Docs at once" })).toBeVisible();
    }
    if (scenario === "capacity") {
      const row = capacity(page).locator(".bs-rows > div").filter({ has: page.getByRole("button", { name: "Increase Docs at once" }) });
      await expect(row.locator(".bs-stepper span")).toHaveText("1");
      await expect(row.getByText(/Not saved/)).toHaveCount(0);
      await row.getByRole("button", { name: "Increase Docs at once" }).click();
      await expect(row.locator(".bs-stepper span")).toHaveText("2");
      await expect(row.getByText("Not saved. Now: 1")).toBeVisible();
      await row.getByRole("button", { name: "Decrease Docs at once" }).click();
      await expect(row.locator(".bs-stepper span")).toHaveText("1");
      await expect(row.getByText(/Not saved/)).toHaveCount(0);
      await expect(page.getByRole("button", { name: "Review changes" })).toBeDisabled();
      await expect(page.getByRole("status").filter({ hasText: "No changes." })).toBeVisible();
      expect(await proposals(page)).toEqual([]);
    }
    if (scenario === "slots") {
      await openBoardPage(page, { tab: "workstreams", feature: "workstreams", scenario, width });
      await expect(page.getByRole("group", { name: "Workstream flow", exact: true })).toBeVisible();
      await expect(waiting(page)).toHaveCount(0);
    }
    if (scenario === "slots-all-projects") {
      await openBoardPage(page, { tab, feature: tab, scenario, width, params: { capacityMax: "partial" } });
      await expect(page.locator(".fb-header").getByText("9 in flight", { exact: true })).toBeVisible();
      await expect(page.locator(".fb-strip").getByText("9 items", { exact: true })).toBeVisible();
      await expect(page.locator("body")).not.toContainText(/\d+ of \d+ slots/);
    }
    if (scenario === "waiting-items") {
      await page.getByText("Show runs", { exact: true }).click();
      await expect(waiting(page).getByRole("listitem")).toHaveCount(2);
    }
  });

  test(`capacity stays editable without live limits at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "capacity-low", width, params: { capacityMax: "unavailable" } });
    await openCapacity(page);
    const panel = capacity(page);
    await expect(panel.getByRole("button", { name: /^Increase / })).toHaveCount(4);
    await expect(panel.locator(".bs-stepper span")).toHaveText(["2", "3", "1", "0"]);
    await expect(panel.getByRole("button", { name: "Decrease Support at once" })).toBeDisabled();
    await expect(panel).not.toContainText(/lowest limit|of \d+ slots|0 means/);
    await expect(panel.getByRole("alert")).toHaveCount(0);
    await expect(page.locator(".fb-header").getByText("6 in flight", { exact: true })).toBeVisible();
    await panel.getByRole("button", { name: "Increase Support at once" }).click();
    await expect(panel.getByText("Not saved. Now: 0")).toBeVisible();
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });

  for (const outcome of ["confirm", "decline", "stale"] as const) test(`capacity review ${outcome} at ${width}px`, async ({ page, context }) => {
    const sidebar = await context.newPage();
    const env = await setup(page, sidebar, width);
    const path = join(env.root, ".conductor/factory.json");
    const card = sidebar.getByRole("region", { name: "Review settings change" });
    try {
      await openCapacity(page);
      const panel = capacity(page);
      const items = panel.getByRole("button", { name: "Increase Items in flight" });
      const cap = panel.getByRole("button", { name: "Decrease Development at once" });
      await items.click();
      await cap.click();
      await expect(cap).toBeDisabled();
      await expect(panel.getByText("Not saved. Now: 6")).toBeVisible();
      await expect(panel.getByText("Not saved. Now: 1")).toBeVisible();
      expect(await proposals(page)).toEqual([]);
      await expect(card).toHaveCount(0);
      await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
      await page.getByRole("button", { name: "Review changes" }).click();
      await expect(card).toBeVisible();
      const proposalsSent = await proposals(page);
      expect(proposalsSent).toEqual([{ projectId: "web", revision: expect.any(String), patches: [
        { path: ["capacity", "itemsInFlight"], value: 7 },
        { path: ["capacity", "perWorkstream", "development"], value: 0 },
      ] }]);
      await expect(card.getByText("Capacity › Items in flight", { exact: true }).locator("..").getByText("6 → 7", { exact: true })).toBeVisible();
      await expect(card.getByText("Capacity › development at once", { exact: true }).locator("..").getByText("1 → 0", { exact: true })).toBeVisible();
      await expect(items).toBeDisabled();
      await expect(page.getByText("Waiting for your confirmation in the Conductor sidebar.")).toBeVisible();
      await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
      if (outcome === "confirm") await reference(page, `capacity-saving-${width}`);
      if (outcome === "stale") await env.host.changeLabel("external");
      const external = outcome === "stale" ? await readFile(path, "utf8") : null;
      await card.getByRole("button", { name: outcome === "decline" ? "Decline" : "Confirm save" }).click();
      await expect(card).toHaveCount(0);
      if (outcome === "confirm") {
        await expect(page.getByRole("status").filter({ hasText: "Saved." })).toBeVisible();
        expect(JSON.parse(await readFile(path, "utf8")).capacity).toEqual({ itemsInFlight: 7, perWorkstream: { development: 0 } });
      } else {
        await expect(page.getByRole("status").filter({ hasText: outcome === "stale" ? "Factory settings changed" : "You declined in the sidebar" })).toBeVisible();
        await expect(panel.getByText("Not saved. Now: 6")).toBeVisible();
        await expect(panel.getByText("Not saved. Now: 1")).toBeVisible();
        await expect(items).toBeEnabled();
        if (outcome === "stale") {
          expect(await readFile(path, "utf8")).toBe(external);
          await reference(page, `capacity-save-fails-${width}`);
        } else await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
      }
    } finally { await env.close(); await sidebar.close(); }
  });
}
