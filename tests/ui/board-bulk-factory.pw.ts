import { expect, test, type Page } from "@playwright/test";
import type { BulkFactoryResult, BulkFactoryReview } from "../../src/shared/bulk-factory";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll, openOverview } from "./harness";

const toggle = (page: Page) => page.getByRole("button", { name: /^(Pause|Resume) all projects$/ });
const root = (page: Page) => page.locator("#root > .fb-shell");
type BoardRequests = { __boardRequests: { name: string; input: Record<string, unknown> }[] };
const requests = (page: Page) => page.evaluate(() => {
  const harness = window as unknown as BoardRequests;
  return harness.__boardRequests;
});
const reviewedProjects = [
  { projectId: "web", name: "web", root: "/checkout/web", paused: true },
  { projectId: "api", name: "api", root: "/checkout/api", paused: false },
  { projectId: "docs", name: "docs", root: "/checkout/docs", paused: false },
];

async function bridge(board: Page, result: BulkFactoryResult) {
  const sidebar = await board.context().newPage();
  let review: BulkFactoryReview | null = null;
  let complete: ((result: BulkFactoryResult | null) => void) | undefined;
  let approvalStarted!: (finish: () => void) => void;
  const readback = new Promise<() => void>((resolve) => { approvalStarted = resolve; });
  await sidebar.exposeFunction("__readBulkFactory", () => review);
  await sidebar.exposeFunction("__answerBulkFactory", (input: { token: string; approve: boolean }) => {
    if (!review || input.token !== review.token || Object.keys(input).length !== 2) throw new Error("Wrong factory review decision.");
    review = null;
    if (!input.approve) { complete?.(null); return null; }
    return new Promise<BulkFactoryResult>((resolve) => {
      approvalStarted(() => { complete?.(result); resolve(result); });
    });
  });
  await board.exposeFunction("__requestBulkFactory", async ({ action }: { action: BulkFactoryReview["action"] }) => {
    const response = new Promise<BulkFactoryResult | null>((resolve) => { complete = resolve; });
    review = { action, projects: reviewedProjects.map((row) => action === "resume" ? { ...row, paused: true } : row),
      token: crypto.randomUUID(), expiresAt: Date.parse("2026-12-08T17:01:00Z") };
    await sidebar.evaluate(() => {
      const harness = window as unknown as { __wakeBulkFactory(): void };
      harness.__wakeBulkFactory();
    });
    return response;
  });
  await openOverview(sidebar, "all-projects", 400, { review: "factory" });
  await expect(sidebar.getByRole("checkbox", { name: "All projects" })).toBeChecked();
  return { sidebar, card: sidebar.getByRole("region", { name: "Review factory changes" }), readback };
}

for (const width of BOARD_WIDTHS) {
  test(`named partial failure and verified mixed readback at ${width}px`, async ({ page }) => {
    const { sidebar, card, readback } = await bridge(page, { matchingCatalog: true, projects: reviewedProjects.map((row) => ({
      ...row, paused: row.projectId !== "api", writeError: row.projectId === "api" ? "The state file is locked." : null, readError: null,
    })) });
    const errors = await openBoardPage(page, { width, scenario: "all-projects", production: true });
    await expect(toggle(page)).toHaveText("Pause all projects");
    await expect(root(page)).toContainText("Paused 1 of 3");
    await toggle(page).click();
    await expect(toggle(page)).toBeDisabled();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(card).toContainText("Pause all projects");
    await expect(card.getByRole("listitem")).toHaveText(["webPaused/checkout/web", "apiRunning/checkout/api", "docsRunning/checkout/docs"]);
    if (width === 800) {
      await expect(card).toMatchAriaSnapshot({ name: "bulk-dashboard-review.aria.yml" });
      await expectLook(sidebar, card, "bulk-dashboard-review.png");
    }
    await expectNoSideScroll(sidebar);
    await card.getByRole("button", { name: "Decline" }).click();
    await expect(card).toHaveCount(0);
    await expect(toggle(page)).toBeEnabled();
    await expect(root(page)).toContainText("Paused 1 of 3");
    await toggle(page).click();
    await card.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(card).toHaveAttribute("aria-busy", "true");
    await expect(toggle(page)).toBeDisabled();
    await expect(page.getByRole("button", { name: "Refresh", exact: true })).toBeDisabled();
    await expect(root(page)).toContainText("Paused 1 of 3");
    (await readback)();
    await expect(card).toHaveCount(0);
    await expect(root(page)).toContainText("Paused 2 of 3");
    const failure = page.getByRole("alert").filter({ hasText: "The state file is locked." });
    await expect(failure).toContainText("api");
    await expect(failure).toContainText("/checkout/api");
    await expect(failure).not.toContainText("Resume each remaining project individually");
    await expect(root(page)).not.toContainText(/all projects (paused|resumed)|success/i);
    await expect(toggle(page)).toBeEnabled();
    await expectLook(page, root(page), `bulk-board-partial-${width}.png`);
    await expectNoSideScroll(page);
    const requestLog = await requests(page);
    expect(requestLog.filter(({ name }) => name === "api.proposeBulkFactory").map(({ input }) => input)).toEqual([{ action: "pause" }, { action: "pause" }]);
    expect(requestLog.filter(({ name }) => ["api.pause", "api.resume", "api.answerBulkFactory"].includes(name))).toEqual([]);
    await page.evaluate(() => {
      const fixture = (window as unknown as { __boardFixture: { setFactoryPaused(id: string, value: boolean): void; changed(): void } }).__boardFixture;
      fixture.setFactoryPaused("docs", false);
      fixture.changed();
    });
    await expect(root(page)).toContainText("Paused 1 of 3");
    await expect(failure).toBeVisible();
    await page.evaluate(() => {
      (window as unknown as { __boardFixture: { setFactoryPaused(id: string, value: boolean): void } }).__boardFixture.setFactoryPaused("docs", true);
    });
    await failure.getByRole("button", { name: "Retry" }).click();
    await expect(failure).toHaveCount(0);
    await expect(root(page)).toContainText("Paused 2 of 3");
    expect((await requests(page)).filter(({ name }) => name === "api.proposeBulkFactory")).toHaveLength(2);
    await page.getByRole("tab", { name: "This project" }).click();
    await expect(toggle(page)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Resume factory", exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test(`unresolved scope hides the bulk control at ${width}px`, async ({ page }) => {
    const errors = await openBoardPage(page, { width, scenario: "bulk-scope-unresolved" });
    await expect(toggle(page)).toHaveCount(0);
    expect((await requests(page)).filter(({ name }) => name === "api.proposeBulkFactory" || name === "api.factoryStatus")).toEqual([]);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}

for (const unknown of [false, true]) test(`partial resume with ${unknown ? "unknown" : "mixed"} readback`, async ({ page }) => {
  const { card, readback } = await bridge(page, { matchingCatalog: true, projects: reviewedProjects.map((row) => ({
    ...row, paused: row.projectId === "api" ? unknown ? null : true : false,
    writeError: row.projectId === "api" && !unknown ? "Resume was refused." : null,
    readError: row.projectId === "api" && unknown ? "Status unavailable." : null,
  })) });
  await openBoardPage(page, { scenario: "all-paused", production: true });
  await expect(toggle(page)).toHaveText("Resume all projects");
  await toggle(page).click();
  await expect(card).toContainText("Resume all projects");
  await card.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(card).toHaveAttribute("aria-busy", "true");
  (await readback)();
  const failure = page.getByRole("alert").filter({ hasText: unknown ? "Status unavailable." : "Resume was refused." });
  await expect(failure).toBeVisible();
  if (unknown) {
    await expect(root(page).locator(".fb-status")).toHaveCount(0);
    await expect(toggle(page)).toHaveCount(0);
    await expect(failure).not.toContainText("Resume each remaining project individually");
  } else {
    await expect(toggle(page)).toHaveText("Pause all projects");
    await expect(failure).toContainText("Resume each remaining project individually from its Conductor sidebar.");
  }
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(root(page)).toContainText("Paused 1 of 3");
  const requestLog = await requests(page);
  expect(requestLog.filter(({ name }) => name === "api.proposeBulkFactory").map(({ input }) => input)).toEqual([{ action: "resume" }]);
  expect(requestLog.filter(({ name }) => name === "api.factoryStatus")).toHaveLength(6);
});

test("a failed sidebar open leaves the current state intact and submits nothing", async ({ page }) => {
  await openBoardPage(page, { scenario: "bulk-open-error", production: true });
  await expect(root(page).locator(".fb-status")).toHaveText("Running");
  await toggle(page).click();
  await expect(page.getByRole("alert")).toContainText("Sidebar unavailable.");
  await expect(root(page).locator(".fb-status")).toHaveText("Running");
  await expect(toggle(page)).toHaveText("Pause all projects");
  expect((await requests(page)).filter(({ name }) => name === "api.proposeBulkFactory")).toEqual([]);
});
