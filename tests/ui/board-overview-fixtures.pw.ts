import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

test("Overview needs-you routes the waiting team to Approvals", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "needs-you" });
  const overview = page.getByRole("region", { name: "Overview", exact: true });
  await expect(overview.getByRole("button", { name: "You: open Approvals" })).toContainText("5 waiting on you");
  const team = overview.getByRole("button", { name: /plan-review: open Approvals for #51/ });
  await expect(team).toContainText("needs you");
  await expectLook(page, overview, "overview-needs-you.png");
  await team.click();
  await expect(page.getByRole("heading", { name: "Approvals", exact: true })).toBeVisible();
});

test("Overview many-teams keeps all four groups without page overflow", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "many-teams" });
  const overview = page.getByRole("region", { name: "Overview", exact: true });
  await expect(overview.locator(".overview-group strong")).toHaveText(["Development", "Support", "Docs", "Shared"]);
  await expect(overview.locator(".overview-team-heading")).toHaveCount(12);
  await expect(overview.getByText("extra-3-2", { exact: true })).toBeVisible();
  await expectLook(page, overview, "overview-many-teams.png");
  await page.setViewportSize({ width: 800, height: 900 });
  await expectNoSideScroll(page);
});

test("Overview teams-error keeps intake and shows the failed read instead of empty teams", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "teams-error" });
  const flow = page.getByRole("region", { name: "Factory flow" });
  await expect(flow.locator(".overview-empty-teams")).toHaveText("Could not load teams: Teams could not be read.");
  await expect(flow.locator(".overview-team-heading")).toHaveCount(0);
  await expect(flow.getByRole("button", { name: /GitHub intake/ })).toBeVisible();
});

test("Overview events-error hides arrows and marks counts unavailable without hiding teams", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "events-error" });
  const flow = page.getByRole("region", { name: "Factory flow" });
  await expect(flow.getByRole("button", { name: /plan-review.*#51/ })).toBeVisible();
  await expect(flow.getByRole("button", { name: /GitHub intake/ })).toContainText("– today");
  await expect(flow.locator("[data-edge-id]")).toHaveCount(0);
});

test("Overview tip-dismissed preserves the flow and keeps the tip hidden after reload", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "tip-dismissed" });
  const tip = page.getByRole("button", { name: "Hide this tip" });
  await tip.click();
  await expect(tip).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole("region", { name: "Factory flow" }).getByText("plan-review", { exact: true })).toBeVisible();
  await expect(tip).toHaveCount(0);
  await expect(page.getByText(/The conductor takes in issues and ideas/)).toHaveCount(0);
});

test("Overview loading is independent of the shell refresh", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "loading" });
  await expect(page.getByRole("status").filter({ hasText: /loading.*flow/i })).toBeVisible();
  await expect(page.getByRole("button", { name: "Refresh", exact: true })).toBeEnabled();
});

test("Overview can load without a focused project", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "no-project" });
  await expect(page.getByRole("region", { name: "Factory flow" })).toHaveCount(0);
});

test("Overview does not advertise an unavailable Workstreams tab", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "workstreams-off" });
  await expect(page.getByRole("button", { name: "Workstreams", exact: true })).toHaveCount(0);
  await expect(page.getByText(/Open Workstreams to see every work item/)).toHaveCount(0);
});

test("Overview shows the chosen project's distinct diagram", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "board-sample" });
  await page.getByRole("tab", { name: "All projects", exact: true }).click();
  await expect(page.getByText("Showing web.", { exact: true })).toBeVisible();
  await page.getByRole("combobox").selectOption("api");
  await expect(page.getByText("Showing api.", { exact: true })).toBeVisible();
  await expect(page.getByText("api-maintenance", { exact: true })).toBeVisible();
  await expect(page.getByText("plan-review", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "You: open Approvals" }).click();
  await page.getByRole("button", { name: "Back to Overview" }).click();
  await expect(page.getByRole("combobox")).toHaveValue("api");
  await expect(page.getByText("Showing api.", { exact: true })).toBeVisible();
});

test("A truncated mixed-event scan presents each sampled count as a lower bound", async ({ page }) => {
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "truncated" });
  const numbers = page.getByRole("list", { name: "Factory flow in numbers" });
  await expect(numbers).toContainText("4,000+");
  await expect(numbers).toContainText("1+");
  await expect(numbers).toContainText("2+");
  await expect(page.locator('[data-edge-id="intake-manual"] text')).toContainText("1+");
});

test("an expired hand-off does not become live again when Overview polls", async ({ page }) => {
  await page.clock.install();
  await openBoardPage(page, { tab: "overview", feature: "overview", scenario: "live" });
  const edge = page.locator('[data-edge-id="from-you"]');
  await expect(edge).toHaveAttribute("data-live", "true");
  await page.clock.setFixedTime(new Date("2026-12-08T17:00:16Z"));
  await page.clock.runFor(16_000);
  await expect.poll(() => page.evaluate(() => {
    const requests = "__overviewRequests" in window ? window.__overviewRequests : null;
    return Array.isArray(requests) ? requests.length : 0;
  })).toBeGreaterThan(1);
  await expect(edge).toHaveAttribute("data-live", "false");
});
