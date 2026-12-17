import { expect, test, type Page } from "@playwright/test";
import type { BoardScenario } from "../../dev/board-fixtures";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

const scenes = {
  running: ["Running", "Pause factory", "6 in flight", "Updated 2 min ago", "Waiting on you · 3", "GitHub label · Manual", "2 automations · last check 1 min ago", "6 items", "1 item", "1 open"],
  quiet: ["Waiting on you · 0", "Intake off", "Automations off", "0 open"],
  paused: ["Paused", "Resume factory", "6 in flight"],
  "all-projects": ["Paused 1 of 3", "9 in flight", "Waiting on you · 5", "1 of 3 projects paused.", "Pause all projects"],
  "all-paused": ["Paused", "9 in flight", "Nothing new starts; running teams finish their stage.", "Resume all projects"],
  "summary-error": ["Running", "Could not read the factory: The summary could not be read."],
  "automation-error": ["Intake sweep failed"],
  "status-unreadable": ["The factory state could not be read.", "6 in flight"],
  "settings-error": ["The settings could not be read.", "6 in flight", "Waiting on you · 3"],
  "settings-rejected": ["Settings transport failed.", "6 in flight", "Waiting on you · 3"],
  "refresh-held": ["6 in flight"],
  "no-project": ["Orca no longer knows this project. Switch to All projects to see the other factories."],
  "bad-file": ["This file doesn't point to a software factory."],
  "missing-file": ["This file doesn't point to a software factory."],
  loading: ["Updating…"],
  "long-text": ["Factory migration and integration infrastructure engineering", "Workstreams and automation configuration history across all environments"],
  "tabs-all": ["Overview"],
  "approvals-only": ["Approvals"],
  "no-tabs": ["No factory views are available yet."],
  "leave-guard": ["Unsaved changes"],
} satisfies Partial<Record<BoardScenario, readonly string[]>>;

const order = ["Overview", "Inbox", "Approvals", "Workstreams", "Teams", "Runs", "Archive", "Activity", "Settings"];
const root = (page: Page) => page.locator("#root > .fb-shell");
const nav = (page: Page) => page.getByRole("navigation", { name: "Factory views" });
const strip = (page: Page) => page.getByRole("region", { name: "Factory status" });
const tab = (page: Page, name: string) => nav(page).getByRole("button", { name, exact: true });
const active = (page: Page, name: string) => expect(tab(page, name)).toHaveAttribute("aria-current", "page");
const action = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const requests = (page: Page) => page.evaluate(() => (window as unknown as {
  __boardRequests: { name: string; input: Record<string, unknown> }[];
}).__boardRequests);

for (const scenario of ["quiet-banner", "quiet-banner-all-projects", "paused-wins"] as const) test(`M5 shell ${scenario}`, async ({ page }) => {
  const paused = scenario === "paused-wins";
  const single = scenario === "quiet-banner";
  const errors = await openBoardPage(page, { tab: "overview", feature: paused ? "overview" : undefined, scenario, production: single });
  const header = page.locator(".fb-header");
  if (paused) {
    await expect(header).toContainText("Nothing new starts; running teams finish their stage.");
    await expect(page.locator(".overview-automation")).toContainText("Paused · nothing new starts");
    await expect(strip(page)).toContainText("Paused");
    await expect(root(page)).not.toContainText(/Quiet hours|Quiet until/);
  } else {
    await expect(header).toContainText(single ? "Quiet hours until 07:00: nothing new starts" : "Quiet hours in 2 of 3 projects.");
    await expect(header).toContainText("Running");
    await expect(header.getByRole("button", { name: /^Resume/ })).toHaveCount(0);
    if (single) await expect(strip(page).getByRole("button", { name: "Quiet until 07:00" })).toBeVisible();
  }
  await expect(header).toMatchAriaSnapshot({ name: `shell-${scenario}.aria.yml` });
  await expectLook(page, header, `shell-${scenario}.png`);
  for (const width of BOARD_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoSideScroll(page);
  }
  if (single) {
    await header.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(page.getByRole("region", { name: "Automations", exact: true })).toBeVisible();
    await expect(header.getByRole("tab", { name: "This project" })).toHaveAttribute("aria-selected", "true");
    await expect(header).toContainText("web");
    await expect(page.getByRole("switch", { name: "Quiet hours" })).toHaveAttribute("aria-checked", "true");
  }
  expect(errors).toEqual([]);
});

for (const view of ["overview", "teams"] as const) {
  test(`${view} keeps the open project in All projects until the user picks another`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: view, production: true, params: { apiFirst: "yes" } });
    await page.getByRole("tab", { name: "All projects" }).click();
    const project = page.getByRole("combobox", { name: /project/i });
    await expect(project).toHaveValue("web");
    await expect(project.getByRole("option").first()).toHaveText("api");
    if (view === "overview") await expect(page.getByText("Showing web.")).toBeVisible();
    else await expect(page.getByRole("button", { name: /plan-build.*Build/ })).toBeVisible();
    await project.selectOption("docs");
    await expect(project).toHaveValue("docs");
    if (view === "overview") await expect(page.getByText("docs-maintenance", { exact: true })).toBeVisible();
    else await expect(page.getByText(/No teams in/)).toBeVisible();
    await checkSurface(page, errors);
  });
}

test("the production board shares scope with the sidebar and handles a scoped reopen", async ({ page }) => {
  const errors = await openBoardPage(page, { scenario: "all-projects", tab: "runs", production: true });
  await active(page, "Runs");
  await expect(root(page)).toContainText("9 in flight");
  await page.getByRole("tab", { name: "This project", exact: true }).click();
  await expect(root(page)).toContainText("6 in flight");
  expect(await requests(page)).toContainEqual({ name: "api.panelScope", input: { allProjects: false } });
  await page.evaluate(() => (window as unknown as {
    __boardFixture: { setScope(all: boolean): void; routeTo(route: { tab: string }): void };
  }).__boardFixture.setScope(true));
  await expect(root(page)).toContainText("9 in flight");
  await page.evaluate(() => (window as unknown as {
    __boardFixture: { routeTo(route: { tab: string }): void };
  }).__boardFixture.routeTo({ tab: "overview" }));
  await active(page, "Overview");
  expect(errors).toEqual([]);
});

for (const width of [1400, 800, 360]) {
  test(`project switch stays under the header actions at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { width, scenario: "running", tab: "overview" });
    const header = page.locator(".fb-header");
    const scope = header.getByRole("tablist");
    for (const [name, count] of [["All projects", 9], ["This project", 6]] as const) {
      const choice = scope.getByRole("tab", { name });
      await choice.click();
      await expect(choice).toHaveAttribute("aria-selected", "true");
      const badge = header.getByText(`${count} in flight`);
      await expect(badge).toBeVisible();
      const box = (await scope.boundingBox())!;
      const refresh = (await header.getByRole("button", { name: "Refresh" }).boundingBox())!;
      expect(box.x + box.width).toBeCloseTo(refresh.x + refresh.width, 0);
      expect(box.y).toBeGreaterThanOrEqual(refresh.y + refresh.height);
      const chips = (await badge.boundingBox())!;
      if (width === 360) expect(box.y).toBeGreaterThanOrEqual(chips.y + chips.height);
      else expect(box.y + box.height / 2).toBeCloseTo(chips.y + chips.height / 2, 0);
      await expectNoSideScroll(page);
    }
    expect(errors).toEqual([]);
  });
}

async function checkSurface(page: Page, errors: string[]) {
  await expectNoSideScroll(page);
  await expect(root(page)).not.toContainText(/\b(slots|limited|Jev|Open factory)\b/i);
  expect(errors, "console and uncaught page errors").toEqual([]);
}

test("the Overview automation value opens project Settings and returns to Overview", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "overview", production: true, scenario: "settings" });
  const link = strip(page).getByRole("button", { name: "2 automations · last check 1 min ago" });
  await expect(link).toBeVisible();
  expect((await requests(page)).some(({ name }) => name === "api.intakeAutomations")).toBe(false);
  await link.click();
  await active(page, "Settings");
  await expect(page.getByRole("region", { name: "Automations", exact: true })).toBeVisible();
  await action(page, "Back to Overview").click();
  await active(page, "Overview");
  await expect(link).toBeVisible();
  await page.getByRole("tab", { name: "All projects" }).click();
  await expect(strip(page)).toContainText("2 automations");
  await expect(link).toHaveCount(0);
  await checkSurface(page, errors);
});

for (const width of BOARD_WIDTHS) {
  for (const scenario of Object.keys(scenes) as (keyof typeof scenes)[]) {
    test(`${scenario} at ${width}px`, async ({ page }) => {
      const errors = await openBoardPage(page, { scenario, width, tab: scenario === "approvals-only" ? undefined : "overview" });
      for (const text of scenes[scenario]) await expect(root(page)).toContainText(text);
      if (scenario === "bad-file" || scenario === "missing-file") {
        await expect(page.getByRole("heading", { name: "Software factory" })).toHaveCount(0);
      } else if (scenario === "no-tabs") {
        await expect(nav(page)).toHaveCount(0);
      } else if (scenario === "approvals-only") {
        await expect(nav(page).getByRole("button")).toHaveText(["Approvals"]);
        await active(page, "Approvals");
      } else {
        await active(page, "Overview");
      }
      if (scenario === "all-projects" || scenario === "all-paused") {
        await expect(action(page, scenario === "all-paused" ? "Resume all projects" : "Pause all projects")).toBeEnabled();
        await expect(strip(page).getByText("Intake", { exact: true })).toHaveCount(0);
        const reads = await requests(page);
        expect(reads.filter(({ name }) => name === "api.factoryStatus").map(({ input }) => input)).toEqual([
          { projectId: "web" }, { projectId: "api" }, { projectId: "docs" },
        ]);
        expect(reads.some(({ name }) => name === "api.factorySettings")).toBe(false);
      }
      if (scenario === "status-unreadable") {
        await expect(root(page)).not.toContainText("Running");
        await expect(action(page, "Pause factory")).toHaveCount(0);
      }
      if (scenario === "summary-error" || scenario === "loading") {
        await expect(root(page)).not.toContainText(/\d+ in flight|Waiting on you · \d+/);
        await expect(strip(page).getByText("In flight", { exact: true })).toHaveCount(0);
      }
      await expect(root(page)).toMatchAriaSnapshot({ name: `board-${scenario}.aria.yml` });
      await expectLook(page, root(page), `board-${scenario}-${width}.png`);
      await checkSurface(page, errors);
      if (scenario === "running" || scenario === "summary-error") {
        const before = (await requests(page)).filter(({ name }) => name === "api.factorySummary").length;
        await action(page, scenario === "running" ? "Refresh" : "Retry").click();
        await expect.poll(async () => (await requests(page)).filter(({ name, input }) => name === "api.factorySummary" && input.projectId === "web").length).toBe(before + 1);
        await expect(action(page, "Refresh")).toBeEnabled();
      }
      if (scenario === "running" || scenario === "automation-error") {
        await action(page, scenario === "running" ? "Waiting on you · 3" : "Intake sweep failed").click();
        await active(page, scenario === "running" ? "Approvals" : "Activity");
        await expect(strip(page)).toHaveCount(0);
      }
      if (scenario === "no-project") {
        await page.getByRole("tab", { name: "All projects", exact: true }).click();
        await expect(root(page)).toContainText("9 in flight");
        expect((await requests(page)).filter(({ name }) => name === "api.panelScope")).toEqual([{ name: "api.panelScope", input: {} }]);
      }
      await checkSurface(page, errors);
    });
  }

  test(`tab order and Back restoration at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { scenario: "tabs-all", tab: "activity", width });
    await expect(nav(page).getByRole("button")).toHaveText(order);
    await active(page, "Activity");
    const filter = page.getByRole("textbox", { name: "Activity filter" });
    await filter.fill("hand-offs");
    await action(page, "Open example run").click();
    await active(page, "Runs");
    await expect(page.getByText("Run: example", { exact: true })).toBeVisible();
    const back = action(page, "Back to Activity");
    await expect(back).toBeVisible();
    await expect(root(page)).toMatchAriaSnapshot({ name: "board-back.aria.yml" });
    await expectLook(page, root(page), `board-back-${width}.png`);
    await checkSurface(page, errors);
    await back.click();
    await active(page, "Activity");
    await expect(filter).toHaveValue("hand-offs");
    await action(page, "Open example run").click();
    await tab(page, "Inbox").click();
    await expect(back).toHaveCount(0);
    for (const name of order) {
      await tab(page, name).click();
      await active(page, name);
      await expect(strip(page)).toHaveCount(name === "Overview" ? 1 : 0);
      await checkSurface(page, errors);
    }
  });

  test(`dirty guard covers every navigation source at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { scenario: "leave-guard", width });
    for (const [from, source, target] of [
      ["Overview", "Inbox", "Inbox"], ["Inbox", "Open example run", "Runs"],
      ["Runs", "Back to Inbox", "Inbox"], ["Inbox", "Simulate navigation to Settings", "Settings"],
    ]) {
      const dirty = page.getByRole("checkbox", { name: "Unsaved changes" });
      const dialog = page.getByRole("dialog", { name: "Discard your changes?" });
      await dirty.check();
      await action(page, source).click();
      await expect(dialog).toBeVisible();
      await checkSurface(page, errors);
      if (from === "Overview") {
        await expect(dialog).toMatchAriaSnapshot({ name: "board-guard.aria.yml" });
        await expectLook(page, page.locator("body"), `board-guard-${width}.png`);
      }
      await dialog.getByRole("button", { name: "Keep editing" }).click();
      await active(page, from);
      await expect(dirty).toBeChecked();
      await action(page, source).click();
      await expect(dialog).toBeVisible();
      await checkSurface(page, errors);
      await dialog.getByRole("button", { name: "Discard" }).click();
      await active(page, target);
      await expect(dirty).not.toBeChecked();
      await checkSurface(page, errors);
    }
  });

  test(`refresh retains same-scope data and shows failure at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { scenario: "refresh-held", width });
    await action(page, "Refresh").click();
    await expect(root(page)).toContainText("Updating…");
    await expect(root(page)).toContainText("6 in flight");
    await page.evaluate(() => {
      if ("__releaseBoardRefresh" in window && typeof window.__releaseBoardRefresh === "function") window.__releaseBoardRefresh();
    });
    await expect(root(page)).toContainText("The summary could not be read.");
    await expect(root(page)).not.toContainText("6 in flight");
    await checkSurface(page, errors);
  });

  test(`same-tab discard clears the draft at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { scenario: "leave-guard", tab: "runs", width });
    await page.getByLabel("Unsaved changes").check();
    await action(page, "Open example run").click();
    await action(page, "Discard").click();
    await expect(page.getByText("Run: example")).toBeVisible();
    await expect(page.getByLabel("Unsaved changes")).not.toBeChecked();
    await checkSurface(page, errors);
    await tab(page, "Activity").click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await active(page, "Activity");
    await checkSurface(page, errors);
  });

  test(`running shell in light theme at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { width, theme: "light" });
    await expect(page.locator("html")).toHaveClass("light");
    await expect(root(page)).toMatchAriaSnapshot({ name: "board-running.aria.yml" });
    await expectLook(page, root(page), `board-light-${width}.png`);
    await checkSurface(page, errors);
  });
}
