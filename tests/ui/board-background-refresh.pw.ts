import { expect, test } from "@playwright/test";
import { openBoardPage } from "./board-harness";

test("changed events and the 15 second timer update the header without refresh", async ({ page }) => {
  await page.clock.install();
  await openBoardPage(page, { tab: "approvals", feature: "approvals", scenario: "approvals-loaded" });
  const header = page.locator(".fb-header");
  await page.evaluate(() => (window as unknown as { __boardFixture: { setWaiting(value: number): void; changed(): void; confirmBrief(): void } }).__boardFixture.setWaiting(1));
  await page.evaluate(() => (window as unknown as { __boardFixture: { setWaiting(value: number): void; changed(): void; confirmBrief(): void } }).__boardFixture.changed());
  await expect(header.getByText("Waiting on you · 1")).toBeVisible();
  await page.evaluate(() => (window as unknown as { __boardFixture: { setWaiting(value: number): void; changed(): void; confirmBrief(): void } }).__boardFixture.confirmBrief());
  await page.clock.fastForward(2_001);
  await expect(header.getByText("Waiting on you · 0")).toBeVisible();
  await expect(page.locator(".board-approval-count").first()).toHaveText("0");
  await page.evaluate(() => (window as unknown as { __boardFixture: { setWaiting(value: number): void; changed(): void; confirmBrief(): void } }).__boardFixture.setWaiting(1));
  await page.clock.fastForward(15_000);
  await expect(header.getByText("Waiting on you · 1")).toBeVisible();
  await expect(header.getByRole("button", { name: "Refresh", exact: true })).toBeEnabled();
  await expect(header.getByText("Updating")).toHaveCount(0);
});

test("a settings draft survives a background read", async ({ page }) => {
  await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings" });
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Intake" }).click();
  const label = page.getByRole("textbox", { name: "Label", exact: true });
  await label.fill("draft-label");
  await page.evaluate(() => (window as unknown as { __boardFixture: { setWaiting(value: number): void; changed(): void; confirmBrief(): void } }).__boardFixture.changed());
  await expect(label).toHaveValue("draft-label");
  await expect(page.getByRole("button", { name: "Review changes" })).toBeEnabled();
});
