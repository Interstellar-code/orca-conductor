import { expect, test, type Page } from "@playwright/test";
import { expectLook, expectNoSideScroll, openSidebar, setFocus, SIDEBAR_NOW, SIDEBAR_WIDTHS } from "./harness";

declare global {
  interface Window {
    __releaseStop(): void;
    __releaseStopReady(): void;
    __releaseStopRead(): void;
    __runDetailRequests: { runId: string }[];
  }
}

const pinned = (page: Page) => page.getByRole("region", { name: "This workspace" });
const stopTracking = (page: Page) => page.getByRole("dialog", { name: "Stop tracking this run?" });
const confirmStopTracking = (page: Page) => stopTracking(page).getByRole("button", { name: "Stop tracking", exact: true }).click();
const actions = (page: Page) => page.evaluate(() => {
  if ("__sidebarActions" in window && Array.isArray(window.__sidebarActions)) return window.__sidebarActions;
  throw new Error("Missing sidebar action recorder.");
});
async function snapshot(page: Page, state: string, width: number, preservePointer = false) {
  await expectNoSideScroll(page);
  await expect(pinned(page)).toMatchAriaSnapshot({ name: `runs-pinned-${state}-${width}.aria.yml` });
  if (preservePointer) {
    if (process.platform === "darwin") await expect(pinned(page)).toHaveScreenshot(`runs-pinned-${state}-${width}.png`);
  } else await expectLook(page, pinned(page), `runs-pinned-${state}-${width}.png`);
}

for (const width of SIDEBAR_WIDTHS) {
  test(`${width}px pinned active run, member and report actions`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-all", width });
    const region = pinned(page);
    await expect(region).toContainText("Keyboard shortcuts help");
    await expect(region.getByRole("heading", { name: "Members · 3" })).toBeVisible();
    await expect(region.getByText("2 in progress · 1 to do · 2 done")).toBeVisible();
    await expect(region.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "2");
    await expect(region.locator("time")).toHaveCount(0);
    await snapshot(page, "active", width);
    await region.getByRole("button", { name: "Show lead terminal" }).click();
    for (const role of ["api#7C20", "tester#3B9E", "ui#D402"]) {
      await region.getByRole("button", { name: `Show terminal: ${role}` }).click();
    }
    await region.getByRole("tab", { name: "Delegation" }).click();
    await expect(region.getByRole("tab", { name: "Delegation" })).toHaveAttribute("aria-selected", "true");
    await region.getByRole("button", { name: "Open full report" }).click();
    expect(await actions(page)).toEqual([
      ...["sidebar-lead", "member-api", "member-tester", "member-ui"].map((terminalId) => ({ name: "api.focus", input: { terminalId } })),
      { name: "api.setMode", input: { terminalId: "sidebar-lead", mode: "delegation" } },
      { name: "api.openReport", input: { runId: "outcome-active" } },
    ]);
  });

  for (const [run, label] of [["done", "Done"], ["partial", "Partly done"], ["failed", "Failed"], ["cancelled", "Cancelled"], ["legacy", "Unknown"]]) {
    test(`${width}px pinned closed run: ${label}`, async ({ page }) => {
      await openSidebar(page, { scenario: "runs-all", width, params: { run: `outcome-${run}` } });
      await expect(pinned(page).getByText(label, { exact: true })).toBeVisible();
      await expect(pinned(page).locator("time")).toHaveCount(run === "legacy" ? 0 : 1);
      await snapshot(page, run!, width);
    });
  }

  test(`${width}px outcome override at rest, pointer and keyboard focus`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-all", width, params: { run: "outcome-override" } });
    const region = pinned(page);
    const disclosure = region.getByRole("button", { name: /set by the lead/i });
    const derived = region.getByText("Derived from the board: Done");
    await expect(region.getByText("Export to PDF still missing")).toBeVisible();
    await expect(derived).toBeHidden();
    await snapshot(page, "override", width);
    await disclosure.hover();
    await expect(derived).toBeVisible();
    await snapshot(page, "override-pointer", width, true);
    await page.mouse.move(0, 0);
    await expect(derived).toBeHidden();
    await region.getByRole("button", { name: "Show lead terminal" }).focus();
    await page.keyboard.press("Tab");
    await expect(disclosure).toBeFocused();
    await expect(derived).toBeVisible();
    await snapshot(page, "override-focus", width);
  });

  test(`${width}px long outcome note wraps`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-all", width, params: { run: "outcome-long-note" } });
    await expect(pinned(page).getByText(/Export to PDF still missing:/)).toBeVisible();
    await snapshot(page, "long-note", width);
  });

  test(`${width}px pending and confirmed brief`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-brief", width });
    const region = pinned(page);
    await expect(region.getByText("Waiting for your confirmation")).toBeVisible();
    await expect(region.getByText("Keyboard focus is visible")).toBeVisible();
    await expect(region.getByText("Task plan · 3")).toBeVisible();
    await snapshot(page, "brief", width);
    await region.getByRole("button", { name: "Confirm and start" }).click();
    await expect(region.getByText("Confirmed; the lead is starting the team.")).toBeVisible();
    expect(await actions(page)).toEqual([{ name: "api.confirmBrief", input: { terminalId: "sidebar-lead" } }]);
    await snapshot(page, "confirmed", width);
  });

  test(`${width}px locked mode and explicit lead pin survive run closure`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-multi-lead", width, params: { locked: "true", stop: "available" } });
    const region = pinned(page);
    const choice = region.getByRole("combobox", { name: "Lead session" });
    await expect(region.getByRole("tab", { name: "Delegation" })).toBeDisabled();
    await expect(region.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
    await snapshot(page, "locked-picker", width);
    await choice.selectOption("sidebar-second");
    await expect(region).toContainText("Second team's run");
    await page.evaluate(() => {
      const host = window as unknown as { __closeSidebarLead(terminalId: string): void };
      host.__closeSidebarLead("sidebar-second");
    });
    await expect(region.getByText("Done", { exact: true })).toBeVisible();
    await expect(choice).toHaveValue("sidebar-second");
    await expect(region.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await choice.selectOption("sidebar-lead");
    await expect(region.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  });
}

test("Stop disarms on Escape, button blur, window blur, expiry, run change, and scope change", async ({ page }) => {
  await page.clock.install({ time: SIDEBAR_NOW });
  await openSidebar(page, { scenario: "runs-multi-lead", clock: null, params: { stop: "available" } });
  const region = pinned(page);
  const stop = region.getByRole("button", { name: "Stop", exact: true });
  const confirm = region.getByRole("button", { name: "Stop this run? Click again", exact: true });
  await stop.click();
  await expect(region.getByRole("status")).toContainText("The worktree stays.");
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await stop.click();
  await region.getByRole("button", { name: "Open full report" }).focus();
  await expect(confirm).toHaveCount(0);
  await stop.click();
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await expect(confirm).toHaveCount(0);
  await stop.click();
  await page.clock.fastForward(6_001);
  await expect(confirm).toHaveCount(0);
  await stop.click();
  await region.getByRole("combobox", { name: "Lead session" }).selectOption("sidebar-second");
  await expect(confirm).toHaveCount(0);
  await stop.click();
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(stop).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await stop.click();
  await setFocus(page, "other");
  await expect(confirm).toHaveCount(0);
  expect(await actions(page)).toEqual([]);
});

test("Stop locks through exact-run readback; keyboard confirmation never forgets the session", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-multi-lead", params: { stop: "held" }, width: 400 });
  const region = pinned(page);
  const stop = region.getByRole("button", { name: "Stop", exact: true });
  await expect(stop).toBeVisible();
  await expect(region.getByRole("button", { name: "Stop tracking", exact: true })).toHaveCount(0);
  await stop.focus();
  await page.keyboard.down("Enter");
  const confirm = region.getByRole("button", { name: "Stop this run? Click again" });
  await expect(confirm).toBeFocused();
  await page.keyboard.down("Enter");
  await expect(confirm).toBeFocused();
  expect(await actions(page)).toEqual([]);
  await page.keyboard.up("Enter");
  await page.keyboard.press("Enter");
  await expect.poll(() => actions(page)).toEqual([{ name: "api.stopRun", input: { runId: "outcome-active" } }]);
  await expect(stop).toBeDisabled();
  await page.keyboard.press("Enter");
  await page.evaluate(() => window.__releaseStop());
  await expect.poll(() => page.evaluate(() => window.__runDetailRequests)).toEqual([{ runId: "outcome-active" }]);
  await expect(region.getByText("Checking whether the run stopped…")).toBeVisible();
  await expect(region.getByText("Stopped. Its worktree stays.")).toHaveCount(0);
  await page.evaluate(() => window.__releaseStopRead());
  await expect(region.getByText("Stopped. Its worktree stays.")).toBeVisible();
  await expect(region.getByRole("heading", { name: "Keyboard shortcuts help" })).toBeVisible();
  await expect(region.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  expect(await actions(page)).toEqual([{ name: "api.stopRun", input: { runId: "outcome-active" } }]);
});

for (const [stop, message] of [
  ["lost", "Run ended; cleanup incomplete"], ["refused", "Stop refused: The workspace binding changed."],
  ["unknown", "Could not confirm Stop. Check the run again; do not resubmit it."],
]) {
  test(`Stop reads exact run after ${stop} and never falls back to Stop tracking`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-all", width: 400, params: { stop: stop! } });
    const region = pinned(page);
    await region.getByRole("button", { name: "Stop", exact: true }).click();
    await region.getByRole("button", { name: "Stop this run? Click again" }).click();
    await expect(region.getByText(message!)).toBeVisible();
    expect(await page.evaluate(() => window.__runDetailRequests)).toEqual([{ runId: "outcome-active" }]);
    if (stop === "lost") {
      await expect(region.getByText("Team lead: Terminal exit was not confirmed.")).toBeVisible();
      await expect(region.getByText("Reviewer: Scoped chat interruption is unavailable.")).toBeVisible();
      await expect(region.getByRole("button", { name: "I closed these agents" })).toBeVisible();
    }
    if (stop === "unknown") {
      await expect(region.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
      await region.getByRole("button", { name: "Check run status" }).click();
      await expect(region.getByText(message!)).toBeVisible();
      expect(await page.evaluate(() => window.__runDetailRequests)).toHaveLength(2);
    }
    await expect(region.getByRole("button", { name: "Stop tracking", exact: true })).toHaveCount(0);
    expect(await actions(page)).toEqual([{ name: "api.stopRun", input: { runId: "outcome-active" } }]);
  });
}

for (const width of SIDEBAR_WIDTHS) {
  test(`${width}px owner confirms partial cleanup after closing the listed agents`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-all", width, params: { stop: "lost" } });
    const region = pinned(page);
    const attest = region.getByRole("button", { name: "I closed these agents" });
    await expect(attest).toHaveCount(0);
    await region.getByRole("button", { name: "Stop", exact: true }).click();
    await region.getByRole("button", { name: "Stop this run? Click again" }).click();
    await expect(attest).toBeVisible();
    await snapshot(page, "stop-incomplete", width);
    await attest.click();
    const confirm = region.getByRole("button", { name: "Confirm agents are closed? Click again" });
    await expect(confirm).toBeVisible();
    expect(await actions(page)).toEqual([{ name: "api.stopRun", input: { runId: "outcome-active" } }]);
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await attest.click();
    await confirm.click();
    await expect(region.getByText("Stopped. Its worktree stays.")).toBeVisible();
    expect(await actions(page)).toEqual([
      { name: "api.stopRun", input: { runId: "outcome-active" } },
      { name: "api.confirmStopCleanup", input: { runId: "outcome-active" } },
    ]);
  });
}

test("Board review selects its run and worktree even when another project is focused", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-all", width: 400, params: { review: "stop", stop: "available" } });
  const review = page.getByRole("region", { name: "Review Stop" });
  await expect(review.getByRole("heading", { name: "Triage login reports" })).toBeVisible();
  await expect(review).toContainText("Run sidebar-other · support");
  await expect(review).toContainText("/project/other");
  await expect(pinned(page)).toBeHidden();
  await expectNoSideScroll(page);
  await expectLook(page, review, "runs-stop-review-400.png");
  await expect(review).toMatchAriaSnapshot({ name: "runs-stop-review-400.aria.yml" });
  await review.getByRole("button", { name: "Stop", exact: true }).click();
  await review.getByRole("button", { name: "Stop this run? Click again" }).click();
  await expect(review.getByText("Stopped. Its worktree stays.")).toBeVisible();
  expect(await actions(page)).toEqual([{ name: "api.stopRun", input: { runId: "sidebar-other" } }]);
});

for (const stop of ["unavailable", "ready-error"]) {
  test(`active run keeps Stop tracking when Stop readiness is ${stop}`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-all", width: 400, params: { stop, review: "stop" } });
    const region = pinned(page);
    const end = region.getByRole("button", { name: "Stop tracking", exact: true });
    await expect(end).toBeEnabled();
    await expect(region.getByText("Agents keep running.")).toBeVisible();
    await expect(region.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Review Stop" })).toHaveCount(0);
    await expectNoSideScroll(page);
    expect(await actions(page)).toEqual([]);
    await end.click();
    expect(await actions(page)).toEqual([]);
    await confirmStopTracking(page);
    await expect(region.getByText("No team run in this workspace.")).toBeVisible();
    expect(await actions(page)).toEqual([{ name: "api.endSession", input: { terminalId: "sidebar-lead" } }]);
  });
}

test("a run without a launch identity keeps Stop tracking and names the blocker", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-all", width: 400, params: { stop: "ineligible" } });
  const region = pinned(page);
  await expect(region.getByText("Team lead: No terminal identity was recorded at launch.")).toBeVisible();
  await expect(region.getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
  await expectNoSideScroll(page);
  await region.getByRole("button", { name: "Stop tracking", exact: true }).click();
  await confirmStopTracking(page);
  expect(await actions(page)).toEqual([{ name: "api.endSession", input: { terminalId: "sidebar-lead" } }]);
});

test("active run keeps Stop tracking until Stop readiness is confirmed", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-all", width: 400, params: { stop: "ready-held" } });
  const region = pinned(page);
  const end = region.getByRole("button", { name: "Stop tracking", exact: true });
  const stop = region.getByRole("button", { name: "Stop", exact: true });
  await expect(end).toBeEnabled();
  await expect(stop).toHaveCount(0);
  await page.evaluate(() => window.__releaseStopReady());
  await expect(stop).toBeEnabled();
  await expect(end).toHaveCount(0);
  expect(await actions(page)).toEqual([]);
});

test("a lead without a run still ends its session, and an archived run never offers Stop", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-brief" });
  await pinned(page).getByRole("button", { name: "Stop tracking", exact: true }).click();
  await confirmStopTracking(page);
  await expect(pinned(page).getByText("No team run in this workspace.")).toBeVisible();
  expect(await actions(page)).toEqual([{ name: "api.endSession", input: { terminalId: "sidebar-lead" } }]);
  await openSidebar(page, { scenario: "runs-all", params: { run: "outcome-archived" } });
  await expect(pinned(page).getByRole("progressbar")).toBeVisible();
  await expect(pinned(page).getByRole("button", { name: "Stop", exact: true })).toHaveCount(0);
});

for (const width of [320, ...SIDEBAR_WIDTHS]) {
  test(`${width}px stop tracking asks first; Cancel and Escape call nothing`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-brief", width });
    const end = pinned(page).getByRole("button", { name: "Stop tracking", exact: true });
    const dialog = stopTracking(page);
    const cancel = dialog.getByRole("button", { name: "Cancel" });
    await end.click();
    await expect(cancel).toBeFocused();
    await expect(dialog).toContainText("will not tell you when they need you");
    await expectNoSideScroll(page);
    await expect(dialog).toBeInViewport({ ratio: 1 });
    await expect(dialog).toMatchAriaSnapshot({ name: `runs-pinned-stop-tracking-${width}.aria.yml` });
    await expectLook(page, dialog, `runs-pinned-stop-tracking-${width}.png`);
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    await expect(end).toBeFocused();
    await end.click();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(await actions(page)).toEqual([]);
    await end.click();
    await confirmStopTracking(page);
    await expect(pinned(page).getByText("No team run in this workspace.")).toBeVisible();
    expect(await actions(page)).toEqual([{ name: "api.endSession", input: { terminalId: "sidebar-lead" } }]);
  });
}

test("a failed stop tracking keeps the run and says why", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-brief", width: 400, params: { end: "error" } });
  await pinned(page).getByRole("button", { name: "Stop tracking", exact: true }).click();
  await confirmStopTracking(page);
  await expect(pinned(page).getByRole("alert")).toContainText("Could not forget the session.");
  await expect(pinned(page).getByRole("button", { name: "Stop tracking", exact: true })).toBeFocused();
});

test("a Stop review arriving closes the open dialog for good", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-all", width: 400, params: { stop: "ineligible" } });
  const region = pinned(page);
  const review = page.getByRole("region", { name: "Review Stop" });
  await region.getByRole("button", { name: "Stop tracking", exact: true }).click();
  await expect(stopTracking(page)).toBeVisible();
  await page.evaluate(() => { (window as unknown as { __openStopReview(): void }).__openStopReview(); });
  const dismiss = review.getByRole("button", { name: "Dismiss review" });
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(dismiss).toBeFocused();
  await dismiss.click();
  await expect(review).toHaveCount(0);
  await expect(region.getByRole("button", { name: "Stop tracking", exact: true })).toBeVisible();
  await expect(page.locator("dialog")).toHaveCount(0);
  expect(await actions(page)).toEqual([]);
});

test("Stop becoming available closes the open dialog for good", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-all", width: 400, params: { stop: "ready-held" } });
  const region = pinned(page);
  await region.getByRole("button", { name: "Stop tracking", exact: true }).click();
  await expect(stopTracking(page)).toBeVisible();
  await page.evaluate(() => window.__releaseStopReady());
  await expect(region.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await expect(stopTracking(page)).toHaveCount(0);
  await expect(region.getByRole("button", { name: "Show lead terminal" })).toBeFocused();
  // The run closing takes Stop away again while this same card stays mounted.
  const card = await region.locator(".sidebar-pinned").elementHandle();
  await page.evaluate(() => { (window as unknown as { __closeSidebarLead(terminalId: string): void }).__closeSidebarLead("sidebar-lead"); });
  await expect(region.getByRole("button", { name: "Stop tracking", exact: true })).toBeVisible();
  expect(await card!.evaluate((node) => node.isConnected)).toBe(true);
  await expect(page.locator("dialog")).toHaveCount(0);
  expect(await actions(page)).toEqual([]);
});

test("the run closing keeps the dialog; the lead ending closes it", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-all", width: 400 });
  const region = pinned(page);
  const end = region.getByRole("button", { name: "Stop tracking", exact: true });
  const host = (name: "__closeSidebarLead" | "__endSidebarLead") => page.evaluate((hook) => {
    (window as unknown as Record<string, (terminalId: string) => void>)[hook]!("sidebar-lead");
  }, name);
  await end.click();
  await host("__closeSidebarLead");
  await expect(region.getByText("Done", { exact: true })).toBeVisible();
  await expect(stopTracking(page)).toBeVisible();
  await stopTracking(page).getByRole("button", { name: "Cancel" }).click();
  await expect(end).toBeFocused();
  await end.click();
  await host("__endSidebarLead");
  await expect(region.getByText("No team run in this workspace.")).toBeVisible();
  await expect(stopTracking(page)).toHaveCount(0);
  await expect(region).toBeFocused();
  expect(await actions(page)).toEqual([]);
});

test("a sidebar terminal that cannot be shown says only why", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-all", width: 400 });
  await page.evaluate(() => { (window as unknown as { __focusError: string }).__focusError = "Orca could not show that terminal."; });
  await pinned(page).getByRole("button", { name: "Show lead terminal" }).click();
  await expect(pinned(page).getByRole("alert")).toHaveText("Orca could not show that terminal.");
});
