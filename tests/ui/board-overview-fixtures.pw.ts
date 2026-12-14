import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";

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
