import { expect, test, type Page } from "@playwright/test";
import { expectLook, expectNoSideScroll, openSidebar, SIDEBAR_WIDTHS } from "./harness";

const pinned = (page: Page) => page.getByRole("region", { name: "This workspace" });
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
    await openSidebar(page, { scenario: "runs-multi-lead", width, params: { locked: "true" } });
    const region = pinned(page);
    const choice = region.getByRole("combobox", { name: "Lead session" });
    await expect(region.getByRole("tab", { name: "Delegation" })).toBeDisabled();
    await snapshot(page, "locked-picker", width);
    await choice.selectOption("sidebar-second");
    await expect(region).toContainText("Second team's run");
    await page.evaluate(() => {
      const host = window as unknown as { __closeSidebarLead(terminalId: string): void };
      host.__closeSidebarLead("sidebar-second");
    });
    await expect(region.getByText("Done", { exact: true })).toBeVisible();
    await expect(choice).toHaveValue("sidebar-second");
    await choice.selectOption("sidebar-lead");
    await region.getByRole("button", { name: "End", exact: true }).click();
    await expect(region).toContainText("Second team's run");
    await expect(choice).toHaveCount(0);
    expect(await actions(page)).toEqual([{ name: "api.endSession", input: { terminalId: "sidebar-lead" } }]);
  });
}
