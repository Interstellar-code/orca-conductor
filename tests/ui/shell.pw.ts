import { expect, test, type Page } from "@playwright/test";
import { expectLook, expectNoSideScroll, openSidebar, setFocus, SIDEBAR_NOW, SIDEBAR_WIDTHS } from "./harness";

const labels = ["Open factory", "Open Teams", "Open Archive"] as const;
const boardButton = (page: Page, name: typeof labels[number]) => page.getByRole("button", { name, exact: true });
const requests = (page: Page) => page.evaluate(() => {
  if ("__boardOpenRequests" in window && Array.isArray(window.__boardOpenRequests)) return window.__boardOpenRequests;
  throw new Error("Missing board navigation recorder.");
});

for (const width of SIDEBAR_WIDTHS) {
  test(`${width}px shell has four tabs and opens the board without changing sidebar scope`, async ({ page }) => {
    await openSidebar(page, { tab: "Runs", scenario: "shell-stubs", width, params: { workspace: "long", setup: "problem", boardOpen: "ready" } });
    const body = page.locator("body");
    const scope = page.getByRole("checkbox", { name: "All projects" });
    const tabs = page.getByRole("tablist", { name: "Factory sidebar" }).getByRole("tab");
    await expect(tabs).toHaveText([/^Overview/, /^Inbox/, /^Approvals/, /^Runs/]);
    await expect(page.getByRole("button", { name: "More", exact: true })).toHaveCount(0);
    for (const label of labels) await expect(boardButton(page, label)).toBeEnabled();
    await expect(page.getByRole("tab", { name: "Runs" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByText("The Conductor CLI could not be installed.")).toBeVisible();
    await expect(page.getByRole("region", { name: "Start a run" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Pause the factory" })).toBeVisible();
    const project = page.locator(".sidebar-project");
    expect(await project.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(true);
    await expectNoSideScroll(page);
    await expect(body).toMatchAriaSnapshot({ name: `shell-${width}.aria.yml` });
    await expectLook(page, body, `shell-${width}.png`);
    await page.getByRole("tab", { name: "Inbox" }).click();
    const inbox = page.getByRole("tabpanel", { name: "Inbox" });
    await expect(inbox.getByText(/not available yet/i)).toBeVisible();
    await expect(inbox.getByRole("button", { name: "Add in Factory Board", exact: true })).toBeEnabled();
    await expect(inbox).toMatchAriaSnapshot({ name: `shell-inbox-${width}.aria.yml` });
    await expectLook(page, body, `shell-inbox-${width}.png`);
    await page.getByRole("tab", { name: "Approvals" }).click();
    await expect(page.getByRole("tabpanel", { name: "Approvals" })
      .getByRole("heading", { name: "Nothing waiting on you" })).toBeVisible();
    await page.getByRole("tab", { name: "Runs" }).click();
    await scope.check();
    await expect(scope).toBeEnabled();
    for (let index = 0; index < labels.length; index++) {
      await boardButton(page, labels[index]).click();
      await expect.poll(() => requests(page)).toHaveLength(index + 1);
    }
    expect(await requests(page)).toEqual([
      { projectId: "project" },
      { projectId: "project", route: { tab: "teams" } },
      { projectId: "project", route: { tab: "archive" } },
    ]);
    await expect(page.getByRole("tab", { name: "Runs" })).toHaveAttribute("aria-selected", "true");
    await expect(scope).toBeChecked();
  });

  test(`${width}px bootstrap, error and no focused workspace`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-no-project", width, params: { state: "error" }, waitUntilReady: false });
    const body = page.locator("body");
    await expect(page.getByRole("alert")).toContainText("The sidebar state did not answer.");
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
    await expect(body).toMatchAriaSnapshot({ name: `shell-error-${width}.aria.yml` });
    await expectLook(page, body, `shell-error-${width}.png`);
    await page.getByRole("button", { name: "Retry" }).click();
    await expect(page.getByRole("tabpanel", { name: "Overview" }).getByText("No project is focused. Focus a project or select All projects.")).toBeVisible();
    for (const label of labels) await expect(boardButton(page, label)).toBeDisabled();
    await expectNoSideScroll(page);
    await expect(body).toMatchAriaSnapshot({ name: `shell-no-project-${width}.aria.yml` });
    await expectLook(page, body, `shell-no-project-${width}.png`);
  });
  test(`${width}px board actions wait for a resolved project`, async ({ page }) => {
    await openSidebar(page, { scenario: "shell-stubs", width, params: { state: "held" }, waitUntilReady: false });
    await expect(page.getByRole("status")).toContainText("Loading");
    await expect(page.getByRole("checkbox", { name: "All projects" })).toBeDisabled();
    for (const label of labels) await expect(boardButton(page, label)).toBeDisabled();
    expect(await requests(page)).toEqual([]);
    await expectNoSideScroll(page);
    await expect(page.locator("body")).toMatchAriaSnapshot({ name: `shell-bootstrap-${width}.aria.yml` });
    await expectLook(page, page.locator("body"), `shell-bootstrap-${width}.png`);
    await page.evaluate(() => {
      if ("__releaseSidebarState" in window && typeof window.__releaseSidebarState === "function") window.__releaseSidebarState();
    });
    for (const label of labels) await expect(boardButton(page, label)).toBeEnabled();
  });
}

test("board shortcuts retarget on focus changes and display host refusal", async ({ page }) => {
  await openSidebar(page, { scenario: "shell-stubs", width: 400 });
  await page.evaluate(() => {
    const host = window as unknown as { __holdSidebarState(): void; __setFocus(value: string): void };
    host.__holdSidebarState();
    host.__setFocus("other");
  });
  for (const label of labels) await expect(boardButton(page, label)).toBeDisabled();
  await expect(page.locator(".sidebar-project")).toHaveCount(0);
  await expect(page.getByRole("status")).toContainText("Loading");
  await page.evaluate(() => {
    if ("__releaseSidebarState" in window && typeof window.__releaseSidebarState === "function") window.__releaseSidebarState();
  });
  await setFocus(page, "other");
  await boardButton(page, "Open Archive").click();
  await expect(page.getByRole("alert")).toContainText("Board refused");
  expect(await requests(page)).toEqual([{ projectId: "other-project", route: { tab: "archive" } }]);
  await expectNoSideScroll(page);
});

test("arming Stop leaves the active run pinned", async ({ page }) => {
  await openSidebar(page, { scenario: "runs", params: { stop: "available" } });
  const workspace = page.getByRole("region", { name: "This workspace" });
  await expect(workspace).toContainText("Keyboard shortcuts help");
  await page.getByRole("button", { name: "All runs", exact: true }).click();
  const active = page.getByRole("region", { name: "All runs" });
  await expect(active.getByRole("link", { name: /Keyboard shortcuts help/ })).toHaveCount(0);
  await workspace.getByRole("button", { name: "Stop", exact: true }).click();
  await expect(workspace.getByRole("button", { name: "Stop this run? Click again" })).toBeVisible();
  await expect(workspace).toContainText("Keyboard shortcuts help");
  await expect(active.getByRole("link", { name: /Keyboard shortcuts help/ })).toHaveCount(0);
});

test("the minute refresh rolls Ended today over at local midnight", async ({ page }) => {
  await page.clock.install({ time: SIDEBAR_NOW });
  await openSidebar(page, { scenario: "runs" });
  const ended = page.getByRole("region", { name: "Ended today" });
  await expect(ended.getByRole("heading")).toHaveText("Ended today · 3");
  await page.clock.setFixedTime(new Date("2026-12-09T00:00:01Z"));
  await page.clock.fastForward(61_000);
  await expect(ended.getByRole("heading")).toHaveText("Ended today · 0");
  expect(await page.evaluate(() => {
    if (!("__runsRequests" in window) || !Array.isArray(window.__runsRequests)) throw new Error("Missing Runs request recorder.");
    return window.__runsRequests.filter((query) => query.endedAfter !== undefined).at(-1);
  })).toEqual({ scope: "all", status: "closed", projectId: "project", limit: 50, endedAfter: "2026-12-09T00:00:00.000Z" });
});
