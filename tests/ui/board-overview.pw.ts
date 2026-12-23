import { expect, test } from "@playwright/test";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";
import { expectReadable } from "./contrast";

for (const scenario of ["quiet-hours", "stall-off"] as const) test(`M5 Overview ${scenario}`, async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "overview", feature: "overview", scenario });
  const automation = page.locator(".overview-automation");
  const description = scenario === "quiet-hours" ? "Sweeps intake, nudges teams" : "Sweeps intake";
  await expect(automation).toContainText(description);
  await expect(page.getByRole("list", { name: "Factory flow in numbers" }).getByRole("listitem").filter({ hasText: /^Orca automation/ }))
    .toContainText(`${description}, ${scenario === "quiet-hours" ? "Quiet hours until 07:00" : "Ran 1 min ago"}`);
  if (scenario === "quiet-hours") await expect(automation).toContainText("Quiet hours until 07:00 · nothing new starts");
  else await expect(automation).not.toContainText(/nudges teams|Quiet hours/);
  const board = page.getByRole("region", { name: "Overview", exact: true });
  await expect(board).not.toContainText(/Jev|Daily digest/);
  await expect(board).toMatchAriaSnapshot({ name: `overview-${scenario}.aria.yml` });
  await expectLook(page, board, `overview-${scenario}.png`);
  for (const width of BOARD_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoSideScroll(page);
    expect(await automation.evaluate((node) => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(0);
  }
  expect(errors).toEqual([]);
});

test("Overview navigates to Approvals", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample" });
  await expect(page.getByRole("heading", { name: "Factory flow" })).toBeVisible();
  await expect(page.getByRole("button", { name: "You: open Approvals" })).toBeVisible();
  await expectNoSideScroll(page);
  await page.getByRole("button", { name: "You: open Approvals" }).click();
  await expect(page.getByRole("heading", { name: "Approvals", exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});
test("Overview distinguishes a failed read from an empty factory", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "call-error" });
  await expect(page.getByRole("alert").filter({ hasText: "Could not load the factory flow" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  await expect(page.getByRole("button", { name: "You: open Approvals" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("A shared workstream and the shared group both render their own teams", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample" });
  const url = new URL(page.url()); url.searchParams.set("shared-collision", "yes");
  await page.goto(url.href);
  await expect(page.locator(".overview-group").filter({ hasText: "Development" })).toBeVisible();
  await expect(page.locator(".overview-group").filter({ hasText: "Shared" })).toBeVisible();
  await expect(page.locator(".overview-team-heading").filter({ hasText: "plan-review" })).toBeVisible();
  await expect(page.getByText("qa-live", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Shared", exact: true }).click();
  await expect(page.locator(".overview-group strong")).toHaveText(["Shared"]);
  await expect(page.locator(".overview-team-heading strong")).toHaveText(["qa-live", "release"]);
  await page.getByRole("button", { name: "Development", exact: true }).click();
  await expect(page.locator(".overview-group strong")).toHaveText(["Development"]);
  await expect(page.locator(".overview-team-heading strong")).toHaveText(["plan-review", "plan-build"]);
});

for (const result of ["success", "error", "transport"] as const) test(`Overview standalone report without Runs: ${result}`, async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample" });
  const url = new URL(page.url()); url.searchParams.set("runs", "off");
  url.searchParams.set("report", result);
  await page.goto(url.href);
  await page.getByRole("button", { name: /plan-review.*#51/ }).click();
  await expect.poll(() => page.evaluate(() => {
    const host = window as unknown as { __boardRequests: { name: string; input: unknown }[] };
    return host.__boardRequests;
  }))
    .toContainEqual({ name: "api.openReport", input: { runId: "run-plan-review" } });
  if (result === "error") await expect(page.getByRole("alert")).toContainText("Report unavailable.");
  else if (result === "transport") await expect(page.getByRole("alert")).toContainText("Report transport failed.");
  else await expect(page.getByRole("alert")).toHaveCount(0);
});

const directOverview = { tab: "overview", scenario: "direct-seven", production: true } as const;

test("Overview badges isolate one group, its arrows and its accessible entries", async ({ page }) => {
  const errors = await openBoardPage(page, directOverview);
  const legend = page.locator(".overview-legend");
  const flow = page.getByRole("region", { name: "Factory flow" });
  const numbers = flow.getByRole("list", { name: "Factory flow in numbers" });
  const direct = legend.getByRole("button", { name: "Direct runs" });
  const support = legend.getByRole("button", { name: "Support" });
  const edges = () => flow.locator("[data-edge-id]").evaluateAll((elements) => elements.map((el) => el.getAttribute("data-edge-id")).sort());
  const fixed = ["from-you", "intake-github", "intake-manual", "tick", "to-you"];
  await expect(legend.getByRole("button")).toHaveText(["Development", "Support", "Shared", "Direct runs"]);
  await expect(legend.getByText("Gate")).toBeVisible();
  await support.press("Enter");
  await expect(support).toHaveAttribute("aria-pressed", "true");
  await expect(flow.locator(".overview-group strong")).toHaveText(["Support"]);
  await expect(numbers).toContainText("bug-triage");
  await expect(numbers).not.toContainText(/plan-review|qa-live|Review the release notes/);
  expect(await edges()).toEqual([...fixed, "start:bug-triage", "start:bug-fix"].sort());
  await direct.press("Space");
  await expect(support).toHaveAttribute("aria-pressed", "false");
  await expect(direct).toHaveAttribute("aria-pressed", "true");
  await expect(flow.locator(".overview-group strong")).toHaveText(["Direct runs"]);
  await expect(flow.locator(".overview-empty-teams")).toHaveCount(0);
  await expect(flow.locator(".overview-direct-card")).toHaveCount(4);
  await expect(numbers).toContainText("Inspect logs");
  await expect(numbers).not.toContainText(/plan-review|bug-triage/);
  expect(await edges()).toEqual([...fixed, "direct:direct-review", "direct:direct-qa", "direct:direct-long", "direct:lead:direct-start"].sort());
  await direct.click();
  await expect(legend.getByRole("button", { pressed: true })).toHaveCount(0);
  await expect(flow.locator(".overview-group strong")).toHaveText(["Development", "Support", "Shared", "Direct runs"]);
  await expect(numbers).toContainText("plan-review");
  expect(errors).toEqual([]);
});

test("Overview keeps the filter across tabs and forgets it after a project change", async ({ page }) => {
  await openBoardPage(page, directOverview);
  await page.getByRole("tab", { name: "All projects" }).click();
  const shared = page.getByRole("button", { name: "Shared", exact: true });
  await shared.click();
  const nav = page.getByRole("navigation", { name: "Factory views" });
  await nav.getByRole("button", { name: "Teams" }).click();
  await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  await nav.getByRole("button", { name: "Overview" }).click();
  await expect(shared).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".overview-group strong")).toHaveText(["Shared"]);
  const project = page.getByRole("combobox");
  await project.selectOption("api");
  await expect(page.getByText("api-maintenance", { exact: true })).toBeVisible();
  await project.selectOption("web");
  await expect(shared).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".overview-group")).toHaveCount(4);
});

test("Overview clears a vanished Direct runs selection even if new runs arrive", async ({ page }) => {
  await openBoardPage(page, { ...directOverview, scenario: "direct-refresh" });
  const direct = page.getByRole("button", { name: "Direct runs", exact: true });
  const change = (count: number) => page.evaluate((count) => {
    const fixture = window.__boardFixture;
    if (!("setDirectRefreshCount" in fixture) || typeof fixture.setDirectRefreshCount !== "function") throw new Error("Missing direct refresh fixture");
    fixture.setDirectRefreshCount(count, true);
  }, count);
  await direct.click();
  await expect(page.locator(".overview-group strong")).toHaveText(["Direct runs"]);
  await change(0);
  await expect(direct).toHaveCount(0);
  await expect(page.locator(".overview-group")).toHaveCount(4);
  await change(1);
  await expect(direct).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator(".overview-group")).toHaveCount(5);
});

for (const theme of ["dark", "light"] as const) {
  test(`Overview filtered flow in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openBoardPage(page, { ...directOverview, theme });
    const overview = page.getByRole("region", { name: "Overview", exact: true });
    await overview.getByRole("button", { name: "Support", exact: true }).click();
    await expect(overview.locator(".overview-group strong")).toHaveText(["Support"]);
    await expectLook(page, overview, `board-overview-filtered-${theme}.png`);
    await expectNoSideScroll(page);
  });
}

test("Overview refreshes direct runs on changes and every 15 seconds", async ({ page }) => {
  await page.clock.install({ time: new Date("2026-12-08T16:59:00Z") });
  await page.clock.pauseAt(new Date("2026-12-08T17:00:00Z"));
  const errors = await openBoardPage(page, { ...directOverview, scenario: "direct-refresh" });
  const flow = page.getByRole("region", { name: "Factory flow" });
  const first = flow.getByRole("button", { name: /open Review the release notes/ });
  const second = flow.getByRole("button", { name: /open Verify the release candidate/ });
  const third = flow.getByRole("button", { name: /open Investigate a long-running direct task/ });
  await expect(first).toBeVisible();
  await expect(second).toHaveCount(0);
  await page.evaluate(() => {
    const fixture = window.__boardFixture;
    if (!("setDirectRefreshCount" in fixture) || typeof fixture.setDirectRefreshCount !== "function") throw new Error("Missing direct refresh fixture");
    fixture.setDirectRefreshCount(2, true);
  });
  await expect(second).toBeVisible();
  await page.evaluate(() => {
    const fixture = window.__boardFixture;
    if (!("setDirectRefreshCount" in fixture) || typeof fixture.setDirectRefreshCount !== "function") throw new Error("Missing direct refresh fixture");
    fixture.setDirectRefreshCount(3, false);
  });
  await page.clock.runFor(14_999);
  await expect(third).toHaveCount(0);
  await page.clock.runFor(1);
  await expect(third).toBeVisible();
  expect(errors).toEqual([]);
});

test("Overview selects a starting direct run after a previous Runs filter", async ({ page }) => {
  const errors = await openBoardPage(page, directOverview);
  const overview = page.getByRole("region", { name: "Overview", exact: true });
  await overview.getByRole("button", { name: /open Review the release notes/ }).click();
  const filters = page.getByRole("group", { name: "Show runs" });
  const needs = filters.getByRole("button", { name: /^Needs you / });
  await needs.click();
  await expect(needs).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Back to Overview" }).click();
  await overview.getByRole("button", { name: /open Starting direct run/ }).click();
  const row = page.getByRole("list", { name: "Runs", exact: true }).getByRole("button", { name: /Starting direct run/ });
  await expect(row).toHaveAttribute("aria-current", "true");
  await expect(page.getByRole("region", { name: "Run report" }).getByRole("heading", { name: "Starting direct run" })).toBeVisible();
  await page.getByRole("button", { name: "Back to Overview" }).click();
  await expect(overview.getByRole("button", { name: /open Starting direct run/ })).toBeVisible();
  expect(errors).toEqual([]);
});

for (const title of ["Review the release notes", "Verify the release candidate", "Investigate a long-running direct task", "Starting direct run"]) {
  test(`Overview opens ${title} in Runs and returns`, async ({ page }) => {
    const errors = await openBoardPage(page, directOverview);
    const overview = page.getByRole("region", { name: "Overview", exact: true });
    const card = overview.getByRole("button", { name: new RegExp(`open ${title}`) });
    await card.click();
    const row = page.getByRole("list", { name: "Runs", exact: true }).getByRole("button", { name: new RegExp(title) });
    await expect(row).toHaveAttribute("aria-current", "true");
    const report = page.getByRole("region", { name: "Run report" });
    await expect(report.getByRole("heading", { name: new RegExp(`^${title}`) })).toBeVisible();
    if (title === "Starting direct run") {
      await expect(report.getByText("Waiting for the run to start.", { exact: true })).toBeVisible();
    } else {
      await expect(report.getByRole("tablist")).toBeVisible();
    }
    await page.getByRole("button", { name: "Back to Overview" }).click();
    await expect(card).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("Overview overflow opens All Runs after a previous filter and returns", async ({ page }) => {
  const errors = await openBoardPage(page, directOverview);
  const overview = page.getByRole("region", { name: "Overview", exact: true });
  const back = page.getByRole("button", { name: "Back to Overview" });
  const filters = page.getByRole("group", { name: "Show runs" });
  const more = overview.getByRole("button", { name: "3 more in Runs →" });
  const hiddenRun = page.getByRole("list", { name: "Runs", exact: true }).getByRole("button", { name: /Inspect logs/ });
  await overview.getByRole("button", { name: /open Review the release notes/ }).click();
  const needs = filters.getByRole("button", { name: /^Needs you / });
  await needs.click();
  await expect(needs).toHaveAttribute("aria-pressed", "true");
  await expect(hiddenRun).toHaveCount(0);
  await back.click();
  await more.click();
  await expect(filters.getByRole("button", { name: "All 15", exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(hiddenRun).toBeVisible();
  await back.click();
  await expect(more).toBeVisible();
  expect(errors).toEqual([]);
});

for (const [width, theme] of [[1400, "dark"], [1400, "light"], [800, "dark"]] as const) {
  test(`Overview direct runs at ${width}px in ${theme}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors = await openBoardPage(page, { ...directOverview, width, theme });
    const overview = page.getByRole("region", { name: "Overview", exact: true });
    const flow = overview.getByRole("region", { name: "Factory flow" });
    const direct = flow.locator(".overview-group").filter({ hasText: "Direct runs" });
    const shared = flow.locator(".overview-group").filter({ hasText: "Shared" });
    await expect(direct).toContainText("7 running");
    await expect(direct.locator(".overview-swatch")).toHaveCSS("background-color", await shared.locator(".overview-swatch").evaluate((swatch) => getComputedStyle(swatch).backgroundColor));
    await expect(overview.locator(".overview-legend").getByText("Direct runs", { exact: true })).toBeVisible();
    const cards = flow.getByRole("button", { name: /: open .* \((needs you|working|waiting)\)$/ });
    await expect(cards).toHaveCount(4);
    await expect(cards.first()).toHaveAccessibleName(/editorial: open Review the release notes/);
    await expect(cards.first()).toContainText("3 of 8 tasks");
    if (theme === "light") await expect(cards.first().locator(".overview-state")).toHaveCSS("color", "rgb(121, 80, 0)");
    await expect(flow.getByRole("button", { name: /qa-live.*#33/ })).toContainText("idle");
    const longTitle = flow.getByRole("button", { name: /open Investigate a long-running direct task/ }).getByText(/^Investigate a long-running direct task/);
    await expect(longTitle).toHaveAttribute("title", /^Investigate a long-running direct task (unbrokenword)+$/);
    expect(await longTitle.evaluate((title) => title.scrollWidth > title.clientWidth)).toBe(true);
    const numbers = flow.getByRole("list", { name: "Factory flow in numbers" });
    const directItems = numbers.getByRole("listitem").filter({ hasText: /Review the release notes|Verify the release candidate|Investigate a long-running direct task|Starting direct run|Check deployment|Update documentation|Inspect logs/ });
    await expect(directItems).toHaveText([
      /Review the release notes.*3 of 8 tasks/, /Verify the release candidate.*2 of 5 tasks/,
      /Investigate a long-running direct task/, /Starting direct run/, /Check deployment/, /Update documentation/, /Inspect logs/,
    ]);
    const inFlight = page.getByRole("region", { name: "Factory status" }).getByRole("term").filter({ hasText: "In flight" });
    await expect(inFlight.locator("..").getByRole("definition")).toHaveText("6 items");
    if (width === 800) {
      await flow.evaluate((diagram) => { diagram.scrollLeft = diagram.scrollWidth; });
      expect(await flow.evaluate((diagram) => diagram.scrollLeft)).toBeGreaterThan(0);
    }
    await expectLook(page, overview, `board-overview-direct-${width}-${theme}.png`);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}

test("Overview has no Direct runs group or legend when there are no live direct runs", async ({ page }) => {
  await openBoardPage(page, { ...directOverview, scenario: "board-sample", feature: "overview" });
  await expect(page.getByRole("list", { name: "Factory flow in numbers" })).toBeAttached();
  await expect(page.getByText("Direct runs", { exact: true })).toHaveCount(0);
});

test("Overview keeps the factory flow on a failed direct-run read", async ({ page }) => {
  const errors = await openBoardPage(page, { ...directOverview, scenario: "direct-error" });
  const flow = page.getByRole("region", { name: "Factory flow" });
  await expect(flow.getByRole("alert")).toHaveText("Could not load direct runs: Run storage is unavailable.");
  await expect(flow.getByRole("button", { name: "You: open Approvals" })).toBeVisible();
  await expect(flow.getByRole("button", { name: /plan-review.*#51/ })).toBeVisible();
  await expect(flow.getByText(/\d+ running/)).toHaveCount(0);
  await expectNoSideScroll(page);
  expect(errors).toEqual([]);
});

test("Overview shows direct runs below the no-workstream-teams message", async ({ page }) => {
  const errors = await openBoardPage(page, { ...directOverview, scenario: "direct-no-teams" });
  const flow = page.getByRole("region", { name: "Factory flow" });
  const noTeams = flow.getByText("No teams are used by this project's workstreams yet.");
  const direct = flow.getByText("Direct runs", { exact: true });
  await expect(noTeams).toBeVisible();
  await expect(direct).toBeVisible();
  await expect(flow.getByText("2 running", { exact: true })).toBeVisible();
  await expect(flow.getByRole("button", { name: /open Verify the release candidate/ })).toBeVisible();
  const noticeBox = (await noTeams.boundingBox())!;
  expect((await direct.boundingBox())!.y).toBeGreaterThanOrEqual(noticeBox.y + noticeBox.height);
  await expectNoSideScroll(page);
  expect(errors).toEqual([]);
});

for (const width of BOARD_WIDTHS) {
  test(`Overview groups and scroll at ${width}px`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const errors = await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample", width });
    await expect(page.getByRole("list", { name: "Factory flow in numbers" })).toBeAttached();
    const region = page.getByRole("region", { name: "Overview", exact: true });
    await expect(region).toMatchAriaSnapshot({ name: "board-overview-sample.aria.yml" });
    await expectLook(page, region, `board-overview-sample-${width}.png`);
    await expectNoSideScroll(page);
    if (width === 800) {
      expect(await region.locator(".overview-diagram-scroll").evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    }
    expect(errors).toEqual([]);
  });
}

test("Overview team state chips and edge labels are readable in the light theme", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample", theme: "light" });
  const card = page.locator(".overview-team").first();
  for (const state of ["working", "waiting", "needs", "idle", "limited", "escalated"]) {
    await card.evaluate((node, name) => {
      node.classList.remove(...["working", "waiting", "needs", "idle", "limited", "escalated"].map((item) => `overview-team-${item}`));
      node.classList.add(`overview-team-${name}`);
    }, state);
    await expectReadable(card.locator(".overview-state"), `${state} chip`);
  }
  await expectReadable(page.locator(".overview-state"), "state chip");
  await expectReadable(page.locator(".overview-edge-label"), "edge label");
  await expect(page.locator(".overview-edge > path").first()).toHaveCSS("opacity", /^0\.[59]$/);
});

test("Overview shows a failed team read as an error", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "teams-error", theme: "light" });
  const error = page.getByRole("region", { name: "Factory flow" }).getByRole("alert");
  await expect(error).toHaveText("Could not load teams: Teams could not be read.");
  await expect(error).toHaveClass(/kit-banner error/);
});
