import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";
import { openSidebar } from "./harness";

test("changed events and the 15 second timer update the header without refresh", async ({ page, context }) => {
  const sidebar = await context.newPage();
  await sidebar.exposeFunction("__notifyBoardConfirmation", () => page.evaluate(() => {
    const fixture = (window as any).__boardFixture;
    fixture.setWaiting(0);
    fixture.changed();
  }));
  await openSidebar(sidebar, { tab: "Approvals", params: { approvals: "worker:sidebar" } });
  await page.clock.install();
  await openBoardPage(page, { tab: "approvals", feature: "approvals", scenario: "approvals-loaded" });
  const header = page.locator(".fb-header");
  await page.evaluate(() => (window as unknown as { __boardFixture: { setWaiting(value: number): void; changed(): void; confirmBrief(): void } }).__boardFixture.setWaiting(1));
  await page.evaluate(() => (window as unknown as { __boardFixture: { setWaiting(value: number): void; changed(): void; confirmBrief(): void } }).__boardFixture.changed());
  await expect(header.getByText("Waiting on you · 1")).toBeVisible();
  await sidebar.getByRole("button", { name: "Confirm and start" }).click();
  await expect(sidebar.getByText("Brief confirmed.")).toBeVisible();
  await page.clock.fastForward(2_001);
  await expect(header.getByText("Waiting on you · 0")).toBeVisible();
  await expect(page.locator(".board-approval-count").first()).toHaveText("0");
  await page.evaluate(() => (window as unknown as { __boardFixture: { setWaiting(value: number): void; changed(): void; confirmBrief(): void } }).__boardFixture.setWaiting(1));
  await page.clock.fastForward(15_000);
  await expect(header.getByText("Waiting on you · 1")).toBeVisible();
  await expect(header.getByRole("button", { name: "Refresh", exact: true })).toBeEnabled();
  await expect(header.getByText("Updating")).toHaveCount(0);
  await sidebar.close();
});

test("large catalogs read immediately on open and refresh, but pace background status reads", async ({ page }) => {
  await page.clock.install();
  await openBoardPage(page, { scenario: "all-projects", params: { manyProjects: "yes" } });
  const statusCount = () => page.evaluate(() => (window as any).__boardRequests.filter((r: { name: string }) => r.name === "api.factoryStatus").length);
  await expect.poll(statusCount).toBe(15);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(statusCount).toBe(30);
  await page.getByRole("tab", { name: "This project", exact: true }).click();
  await expect.poll(statusCount).toBe(31);
  await page.getByRole("tab", { name: "All projects", exact: true }).click();
  await expect.poll(statusCount).toBe(46);
  const before = await page.evaluate(() => (window as any).__boardRequests.length);
  await page.evaluate(() => (window as any).__boardFixture.changed());
  await expect.poll(statusCount).toBe(54);
  await page.clock.fastForward(2_001);
  await expect.poll(statusCount).toBe(61);
  const total = await page.evaluate(() => (window as any).__boardRequests.length);
  expect((total - before) * 2).toBeLessThan(120); // Requests and their replies count against the frame budget.
});

test("a settings draft survives a background read", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings" });
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Intake" }).click();
  const label = page.getByRole("textbox", { name: "Label", exact: true });
  await label.fill("draft-label");
  await expect(page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Intake Unsaved changes" })).toBeVisible();
  await page.evaluate(() => (window as unknown as { __boardFixture: { setWaiting(value: number): void; changed(): void; confirmBrief(): void } }).__boardFixture.changed());
  await expect(label).toHaveValue("draft-label");
  await expect(page.getByRole("button", { name: "Review changes" })).toBeEnabled();
});
