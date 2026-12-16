import { expect, test, type Page } from "@playwright/test";
import { openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

const openLabel = "Open in the Conductor panel";
const approvalButtons = /^(Confirm and start|Approve|Send back|Undo|Revoke)$/;
// This fixture has no mutating controls; only these reads and the sidebar navigation may reach the worker.
const boardRequests = {
  "api.approvals": true, "api.boardProjects": true, "api.boardRoute": true, "api.boardTakenOver": true,
  "api.capacity": true, "api.factorySettings": true, "api.factoryStatus": true, "api.factorySummary": true,
  "api.limits": true, "api.openConductorPanel": true, "api.panelScope": true,
};
const requests = (page: Page) => page.evaluate(() => {
  // The fake board bridge owns this test-only request log.
  const host = window as unknown as { __boardRequests: { name: string; input: unknown }[] };
  return host.__boardRequests;
});

for (const state of ["loaded", "empty"] as const) test(`Factory Board Approvals is view-only (${state})`, async ({ page }) => {
  await page.clock.install();
  const errors = await openBoardPage(page, { tab: "approvals", feature: "approvals", scenario: `approvals-${state}`, width: 1100 });
  const approvals = page.locator(".board-approvals");
  await expect(approvals.getByRole("button", { name: approvalButtons })).toHaveCount(0);
  if (state === "loaded") {
    for (const title of ["Confirm the migration brief", "Review the migration plan"]) {
      const card = approvals.getByRole("article", { name: title });
      await expect(card).toBeVisible();
      const open = card.getByRole("button", { name: openLabel, exact: true });
      await expect(open).toHaveCount(1);
      await open.click();
    }
    expect((await requests(page)).filter(({ name }) => name === "api.openConductorPanel")).toEqual([
      { name: "api.openConductorPanel", input: {} }, { name: "api.openConductorPanel", input: {} },
    ]);
  } else {
    await expect(approvals.getByText("New approvals show up here, oldest first.")).toBeVisible();
    await expect(approvals.getByRole("button", { name: openLabel })).toHaveCount(0);
  }
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.clock.fastForward(16_000);
  await expectNoSideScroll(page);
  expect((await requests(page)).filter(({ name }) => !Object.hasOwn(boardRequests, name))).toEqual([]);
  expect(errors).toEqual([]);
  await expect(approvals).toMatchAriaSnapshot({ name: `board-approvals-view-${state}.aria.yml` });
  await expectLook(page, approvals, `board-approvals-view-${state}.png`);
});

test("Factory Board Approvals reports when the panel cannot open", async ({ page }) => {
  await openBoardPage(page, { tab: "approvals", feature: "approvals", scenario: "approvals-loaded" });
  const url = new URL(page.url());
  url.searchParams.set("open-panel", "error");
  await page.goto(url.href);
  await page.getByRole("article", { name: "Confirm the migration brief" }).getByRole("button", { name: openLabel }).click();
  const alert = page.getByRole("alert").filter({ hasText: "Sidebar unavailable." });
  await expect(alert).toMatchAriaSnapshot("- alert: 'Could not open the Conductor panel: Sidebar unavailable.'");
  await expectLook(page, alert, "board-approvals-view-navigation-error.png");
  expect((await requests(page)).filter(({ name }) => !Object.hasOwn(boardRequests, name))).toEqual([]);
});
