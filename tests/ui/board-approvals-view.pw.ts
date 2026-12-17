import { expect, test, type Page } from "@playwright/test";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

const openLabel = "Open in the Conductor panel";
const approvalButtons = /^(Confirm and start|Approve|Send back|Undo|Revoke)$/;
// This fixture has no mutating controls; only these reads and the sidebar navigation may reach the worker.
const boardRequests = {
  "api.approvals": true, "api.boardProjects": true, "api.boardRoute": true, "api.boardTakenOver": true,
  "api.bulkFactoryBusy": true, "api.capacity": true, "api.factorySettings": true, "api.factoryStatus": true, "api.factorySummary": true,
  "api.limits": true, "api.openConductorPanel": true, "api.panelScope": true,
};
const requests = (page: Page) => page.evaluate(() => {
  // The fake board bridge owns this test-only request log.
  const host = window as unknown as { __boardRequests: { name: string; input: unknown }[] };
  return host.__boardRequests;
});

for (const theme of ["dark", "light"] as const) for (const width of BOARD_WIDTHS) {
  test(`skill-missing approval is read-only at ${width}px in ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "approvals", feature: "approvals", scenario: "skill-missing", width, theme });
    const card = page.getByRole("article").filter({ hasText: "skill impeccable is not installed" });
    await expect(card).toContainText("Install it and Rescan, then retry.");
    await expect(card.getByRole("button", { name: /^Retry/ })).toHaveCount(0);
    await expect(card.getByRole("button", { name: "Take over", exact: true })).toHaveCount(0);
    await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
    const ref = `f19-board-skill-missing-${width}-${theme}`;
    await expect(card).toMatchAriaSnapshot({ name: `${ref}.aria.yml` });
    await expectLook(page, card, `${ref}.png`);
    await card.getByRole("button", { name: openLabel, exact: true }).click();
    expect((await requests(page)).filter(({ name }) => ["api.openConductorPanel", "api.retryCard", "api.takeOverCard"].includes(name))).toEqual([
      { name: "api.openConductorPanel", input: {} },
    ]);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}

test("M5 escalation-stalled board hands Take over to the sidebar", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "approvals", feature: "approvals", scenario: "escalation-stalled", production: true });
  const card = page.getByRole("article").filter({ hasText: "No progress for 45 min" });
  await expect(card).toContainText("Escalation · Development › Test");
  await expect(card).toContainText("No progress for 45 min; 2 nudges got no answer.");
  await expect(card).toContainText("Opens the Conductor panel to confirm.");
  await expect(card.getByRole("button", { name: /^Retry/ })).toHaveCount(0);
  await expect(card).not.toContainText(/usage limit|reset|Jev|Daily digest/i);
  await expect(card).toMatchAriaSnapshot({ name: "board-escalation-stalled.aria.yml" });
  await expectLook(page, card, "board-escalation-stalled.png");
  for (const width of BOARD_WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoSideScroll(page);
  }
  await card.getByRole("button", { name: "Take over", exact: true }).click();
  await expect(card).toBeVisible();
  expect((await requests(page)).filter(({ name }) => ["api.openConductorPanel", "api.takeOverCard", "api.retryCard"].includes(name))).toEqual([
    { name: "api.openConductorPanel", input: {} },
  ]);
  expect(errors).toEqual([]);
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
