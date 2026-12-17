import { expect, test, type Page } from "@playwright/test";
import { expectNoSideScroll, openSidebar, setFocus, SIDEBAR_WIDTHS } from "./harness";

type InboxCall = { name: string; input: Record<string, unknown> };
interface InboxHarness {
  __inboxRequests: InboxCall[];
  __releaseInbox(): void;
  __setInboxFault(fault: string): void;
}
const calls = (page: Page) => page.evaluate(() => (window as unknown as InboxHarness).__inboxRequests);
const panel = (page: Page) => page.getByRole("tabpanel", { name: /^Inbox/ });
const waiting = (page: Page) => panel(page).getByRole("region", { name: "Waiting for the next sweep" });
const openBoard = (page: Page) => panel(page).getByRole("button", { name: "Add in Factory Board", exact: true });

async function openInbox(page: Page, scenario = "board", width = 480) {
  await openSidebar(page, { tab: "Inbox", scenario: "shell-stubs", width, params: { inbox: scenario } });
  await expect(waiting(page)).toBeVisible();
}

for (const width of SIDEBAR_WIDTHS) {
  for (const [scenario, copy] of [
    ["board", "Sweep estimate: in 4 min · every 5 min"],
    ["paused", "The factory is paused, so the sweep waits."],
    ["intake-off", "Intake is off for this project, so there is nothing to sweep."],
    ["github-error", "GitHub discovery failed"],
    ["empty", "No requests waiting for the next sweep."],
    ["blocked", "The GitHub issue creation is unconfirmed."],
    ["unlisted", "The sweep has 2 more requests not listed here."],
    ["unknown", "Sweep timing is unavailable."],
    ["long", "Age unknown"],
    ["no-last", "No sweep has run yet · every 5 min"],
  ]) test(`${scenario}: Waiting content fits at ${width}px`, async ({ page }) => {
    await openInbox(page, scenario, width);
    await expect(waiting(page)).toContainText(copy);
    await expect(openBoard(page)).toBeEnabled();
    if (["paused", "intake-off", "unknown"].includes(scenario)) await expect(waiting(page)).not.toContainText("Sweep estimate:");
    await expectNoSideScroll(page);
  });
}

test("Waiting keeps counts and aggregate rows scoped", async ({ page }) => {
  await openInbox(page);
  await expect(page.getByRole("tab", { name: "Inbox 2" })).toBeVisible();
  await expect(waiting(page)).toContainText("Waiting for the next sweep · 2");
  await expect(waiting(page)).toContainText("Age unknown");
  expect((await calls(page)).filter(({ name }) => name === "api.intakePending")).toHaveLength(1);
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(waiting(page)).toContainText("Support request");
  await expect(waiting(page)).toContainText("Support issue blocked");
  await expect(waiting(page)).not.toContainText("Missing project tag");
  await expect(waiting(page)).not.toContainText("Sweep estimate:");
  await expect(openBoard(page)).toBeDisabled();
  await expect(panel(page).getByText("Turn off All projects to add a request.")).toBeVisible();
});

test("Blocked requests show reasons, not sidebar mutation controls", async ({ page }) => {
  await openInbox(page, "blocked");
  await expect(waiting(page)).toContainText("Needs a look");
  await expect(waiting(page)).toContainText("The GitHub issue creation is unconfirmed.");
  await expect(waiting(page)).not.toContainText("No requests waiting");
  await expect(page.getByRole("tab", { name: "Inbox", exact: true })).toBeVisible();
  await expect(panel(page).getByRole("button")).toHaveText(["Add in Factory Board"]);
  await expect(panel(page).getByRole("textbox")).toHaveCount(0);
  await expect(panel(page)).not.toContainText("Live Inbox actions aren’t enabled yet.");
  expect((await calls(page)).map(({ name }) => name).sort()).toEqual(["api.intakePending", "api.intakeStatus"]);
});

test("GitHub discovery failure keeps manual requests visible; Retry rereads the focused project", async ({ page }) => {
  await openInbox(page, "github-error");
  await expect(waiting(page)).toContainText("Polish keyboard shortcuts");
  await expect(waiting(page)).not.toContainText("No requests waiting");
  await expect(page.getByRole("tab", { name: "Inbox", exact: true })).toBeVisible();
  await expect(waiting(page).getByRole("alert")).toContainText("GitHub discovery failed");
  await waiting(page).getByRole("button", { name: "Retry", exact: true }).click();
  await expect.poll(async () => (await calls(page)).filter(({ name }) => name === "api.intakePending")).toEqual([
    { name: "api.intakePending", input: { projectId: "project" } },
    { name: "api.intakePending", input: { projectId: "project" } },
  ]);
});

test("Waiting ignores delayed results from an old lease even on return to the same project", async ({ page }) => {
  await openSidebar(page, { tab: "Inbox", scenario: "shell-stubs", params: { inbox: "slow" } });
  await expect(panel(page).getByText("Loading Inbox…", { exact: true })).toBeVisible();
  await setFocus(page, "other");
  await expect(waiting(page)).toContainText("Support request");
  await setFocus(page, "main");
  await expect(waiting(page)).toContainText("Polish keyboard shortcuts");
  await page.evaluate(() => (window as unknown as InboxHarness).__releaseInbox());
  await expect(waiting(page)).not.toContainText("Old lease request");
  await expect(page.getByRole("tab", { name: "Inbox 2" })).toBeVisible();
});

test("Waiting preserves stale results and throttles passive refresh after failures", async ({ page }) => {
  await openInbox(page);
  await expect(waiting(page)).toContainText("Polish keyboard shortcuts");
  await page.evaluate(() => (window as unknown as InboxHarness).__setInboxFault("pending"));
  await page.clock.setFixedTime(new Date("2026-12-08T17:01:01Z"));
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(waiting(page)).toContainText("Showing the last known pending requests.");
  await expect(waiting(page)).toContainText("Polish keyboard shortcuts");
  const count = (await calls(page)).filter(({ name }) => name === "api.intakePending").length;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  expect((await calls(page)).filter(({ name }) => name === "api.intakePending")).toHaveLength(count);
  await waiting(page).getByRole("button", { name: "Retry" }).click();
  await expect(waiting(page)).not.toContainText("Showing the last known pending requests.");
  expect((await calls(page)).filter(({ name }) => name === "api.intakePending")).toHaveLength(count + 1);
});

for (const scenario of ["board", "paused", "intake-off", "github-error", "empty", "blocked"]) test(`Inbox reference: ${scenario}`, async ({ page }) => {
  await openInbox(page, scenario);
  await expectNoSideScroll(page);
  await expect(panel(page)).toMatchAriaSnapshot({ name: `inbox-${scenario}.aria.yml` });
  if (process.platform === "darwin") {
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot(`inbox-${scenario}.png`, { fullPage: true });
  }
});
