import { expect, test, type Locator, type Page } from "@playwright/test";
import { expectLook, expectNoSideScroll, openSidebar, SIDEBAR_WIDTHS } from "./harness";

const factory = (page: Page) => page.getByRole("region", { name: "Factory runs" });
const all = (page: Page) => page.getByRole("region", { name: "All runs" });
const ended = (page: Page) => page.getByRole("region", { name: "Ended today" });
const requests = (page: Page) => page.evaluate(() => {
  if ("__runsRequests" in window && Array.isArray(window.__runsRequests)) return window.__runsRequests;
  throw new Error("Missing runs request recorder.");
});
const actions = (page: Page) => page.evaluate(() => {
  if ("__sidebarActions" in window && Array.isArray(window.__sidebarActions)) return window.__sidebarActions;
  throw new Error("Missing sidebar action recorder.");
});
const startFactoryRun = (page: Page) => page.evaluate(() => {
  if ("__startFactoryFixtureRun" in window && typeof window.__startFactoryFixtureRun === "function") window.__startFactoryFixtureRun();
  else throw new Error("Missing Factory fixture start hook.");
});

async function snapshot(page: Page, target: Locator, name: string) {
  await expectNoSideScroll(page);
  await expect(target).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
  await expectLook(page, target, `${name}.png`);
}

for (const width of SIDEBAR_WIDTHS) {
  test(`${width}px light sidebar shows the Start, pinned, factory and ended sections`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs", width, theme: "light" });
    await page.setViewportSize({ width, height: 1500 });
    await expect(page.getByRole("region", { name: "Start a run" }).getByRole("combobox", { name: "Team" })).toHaveValue("file:.conductor/teams/web.team.json");
    await expect(page.getByRole("region", { name: "This workspace" })).toContainText("Keyboard shortcuts help");
    await expect(factory(page).getByRole("heading")).toHaveText("Factory runs · 2");
    await ended(page).getByRole("button", { name: "Show" }).click();
    await expect(ended(page).getByText("Archived", { exact: true })).toBeVisible();
    await expectNoSideScroll(page);
    await expect(page.locator("body")).toMatchAriaSnapshot({ name: `runs-light-${width}.aria.yml` });
    if (process.platform === "darwin") {
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot(`runs-light-${width}.png`);
    }
  });

  test(`${width}px scoped factory runs and report links`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs", width });
    const region = factory(page);
    await expect(region.getByRole("heading", { name: "Factory runs · 2" })).toBeVisible();
    const dark = region.getByRole("link", { name: /#142 Dark mode toggle.*Development › Build/ });
    const login = region.getByRole("link", { name: /#57 Login loop on Safari.*Support › Triage/ });
    await expect(dark).toBeVisible();
    await expect(login).toBeVisible();
    await expect(region.getByText("Keyboard shortcuts help")).toHaveCount(0);
    await expect(page.getByRole("tab", { name: /^Runs\s*3$/ })).toBeVisible();
    await expect(ended(page).getByRole("heading", { name: "Ended today · 3" })).toBeVisible();
    await snapshot(page, page.locator("body"), `runs-default-${width}`);
    await dark.click();
    await login.click();
    expect(await actions(page)).toEqual(expect.arrayContaining([
      { name: "api.openReport", input: { runId: "factory-dark" } },
      { name: "api.openReport", input: { runId: "factory-login" } },
    ]));
    const calls = await requests(page);
    expect(calls).toContainEqual({ scope: "live", status: "active", limit: 1, projectId: "project" });
    expect(calls).toContainEqual({ scope: "live", status: "active", limit: 50, projectId: "project" });
    expect(calls).toContainEqual({ scope: "live", status: "closed", waitingOn: "checks", limit: 50, projectId: "project" });
    const midnight = await page.evaluate(() => { const date = new Date(); date.setHours(0, 0, 0, 0); return date.toISOString(); });
    expect(calls).toContainEqual({ scope: "all", status: "closed", limit: 50, endedAfter: midnight, projectId: "project" });
  });

  test(`${width}px all runs respects project scope and pin`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-all", width });
    await factory(page).getByRole("button", { name: "All runs", exact: true }).click();
    await expect(all(page).getByRole("heading", { name: "All runs · 3" })).toBeVisible();
    await expect(all(page).getByRole("link", { name: /Review keyboard navigation/ })).toBeVisible();
    await expect(all(page).getByText("Keyboard shortcuts help")).toHaveCount(0);
    await expect(all(page).getByText("Triage login reports")).toHaveCount(0);
    await snapshot(page, all(page), `runs-all-scoped-${width}`);
    await page.getByRole("checkbox", { name: "All projects" }).check();
    await expect(all(page).getByRole("heading", { name: "All runs · 4" })).toBeVisible();
    const other = all(page).getByRole("link", { name: /Triage login reports/ });
    await expect(other).toBeVisible();
    await snapshot(page, all(page), `runs-all-projects-${width}`);
    await other.click();
    expect(await actions(page)).toContainEqual({ name: "api.openReport", input: { runId: "sidebar-other" } });
    await all(page).getByRole("button", { name: "Factory runs" }).click();
    await expect(factory(page).getByRole("heading", { name: "Factory runs · 2" })).toBeVisible();
    await page.getByRole("tab", { name: /^Overview/ }).click();
    await expect(page.getByRole("checkbox", { name: "All projects" })).toBeChecked();
    await page.getByRole("tab", { name: /^Runs/ }).click();
    await expect(page.getByRole("checkbox", { name: "All projects" })).toBeChecked();
  });

  test(`${width}px selecting a different pinned lead updates the active list`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-multi-lead", width });
    await factory(page).getByRole("button", { name: "All runs", exact: true }).click();
    await expect(all(page).getByText("Keyboard shortcuts help")).toHaveCount(0);
    await page.getByRole("combobox", { name: "Lead session" }).selectOption("sidebar-second");
    await expect(page.getByRole("region", { name: "This workspace" })).toContainText("Second team's run");
    await expect(all(page).getByRole("link", { name: /Keyboard shortcuts help/ })).toBeVisible();
    await snapshot(page, all(page), `runs-pin-selection-${width}`);
  });

  test(`${width}px ordinary active runs open All runs automatically`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-other-only", width });
    await expect(all(page).getByRole("heading")).toHaveText("All runs · 1");
    await expect(all(page).getByRole("link", { name: /Review keyboard navigation/ })).toBeVisible();
    await expect(page.getByRole("tab", { name: /^Runs\s*2$/ })).toBeVisible();
    await expect(factory(page)).toHaveCount(0);
    await snapshot(page, all(page), `runs-auto-all-${width}`);
  });

  test(`${width}px a lone pinned run is shown above, not reported missing`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-pin-only", width });
    await expect(page.getByRole("region", { name: "This workspace" })).toContainText("Keyboard shortcuts help");
    await expect(all(page).getByText("The pinned run is shown above.")).toBeVisible();
    await expect(all(page).getByRole("link")).toHaveCount(0);
    await expect(page.getByRole("tab", { name: /^Runs\s*1$/ })).toBeVisible();
    await snapshot(page, all(page), `runs-pin-only-${width}`);
  });

  test(`${width}px no active runs`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-none", width });
    await expect(page.getByText("No team run in this workspace.")).toBeVisible();
    await expect(factory(page).getByText("No factory runs yet.")).toBeVisible();
    await expect(page.getByRole("tab", { name: "Runs", exact: true })).toBeVisible();
    await snapshot(page, page.locator("body"), `runs-none-${width}`);
  });

  test(`${width}px ended runs expand and collapse`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-ended-open", width });
    const region = ended(page);
    await expect(region.getByRole("heading", { name: /Ended today · \d+/ })).toBeVisible();
    await region.getByRole("button", { name: "Show" }).click();
    await expect(region.getByText("Archived", { exact: true })).toBeVisible();
    await snapshot(page, region, `runs-ended-open-${width}`);
    await region.getByRole("button", { name: "Hide" }).click();
    await expect(region.getByText("Archived", { exact: true })).toHaveCount(0);
    await snapshot(page, region, `runs-ended-closed-${width}`);
  });

  test(`${width}px ended pinned run remains in the list`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-ended-pinned", width });
    await ended(page).getByRole("button", { name: "Show" }).click();
    const row = ended(page).getByRole("link", { name: /Polish the settings page/ });
    await expect(row).toContainText("pinned above");
    await snapshot(page, ended(page), `runs-ended-pinned-${width}`);
    await row.click();
    expect(await actions(page)).toContainEqual({ name: "api.openReport", input: { runId: "outcome-done" } });
  });

  test(`${width}px ended list announces its 50 row limit`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-ended-many", width });
    await ended(page).getByRole("button", { name: "Show" }).click();
    await expect(ended(page).getByRole("heading", { name: "Ended today · 56" })).toBeVisible();
    await expect(ended(page).getByText("Showing 50 of 56")).toBeVisible();
    await expect(ended(page).getByRole("button", { name: "Open Archive" })).toBeEnabled();
    await expect(ended(page).getByRole("link")).toHaveCount(50);
    await expectNoSideScroll(page);
    await expect(ended(page)).toMatchAriaSnapshot({ name: `runs-ended-many-${width}.aria.yml` });
    if (process.platform === "darwin") {
      await ended(page).getByText("Showing 50 of 56").scrollIntoViewIfNeeded();
      await page.mouse.move(0, 0);
      await expect(page).toHaveScreenshot(`runs-ended-many-${width}.png`);
    }
  });

  test(`${width}px failed lists retry independently`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-error", width });
    const active = page.getByRole("region", { name: "Active runs", exact: true });
    await expect(active).toContainText("Could not load active runs");
    await expect(ended(page)).toContainText("Could not load ended runs");
    await snapshot(page, page.locator("body"), `runs-error-${width}`);
    await active.getByRole("button", { name: "Retry" }).click();
    await expect(factory(page).getByRole("link", { name: /#142 Dark mode toggle/ })).toBeVisible();
    await expect(ended(page)).toContainText("Could not load ended runs");
    await ended(page).getByRole("button", { name: "Retry" }).click();
    await expect(ended(page).getByRole("heading", { name: /Ended today · \d+/ })).toBeVisible();
  });

  test(`${width}px loading lists`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-loading", width });
    await expect(page.getByRole("region", { name: "Active runs", exact: true }).getByText("Loading active runs…")).toBeVisible();
    await expect(factory(page)).toHaveCount(0);
    await expect(all(page)).toHaveCount(0);
    await expect(ended(page).getByText("Loading ended runs…")).toBeVisible();
    await snapshot(page, page.locator("body"), `runs-loading-${width}`);
  });

  test(`${width}px no focused project makes no scoped reads`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-no-project", width });
    await expect(page.getByText("No project is focused. Focus a project or select All projects.")).toBeVisible();
    expect(await requests(page)).toEqual([]);
    await snapshot(page, page.locator("body"), `runs-no-project-${width}`);
    await page.getByRole("checkbox", { name: "All projects" }).check();
    await expect(factory(page).getByRole("heading", { name: /Factory runs · \d+/ })).toBeVisible();
    expect(await requests(page)).toContainEqual({ scope: "live", status: "active", limit: 50 });
  });

  test(`${width}px row states and long titles`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-row-states", width });
    await expect(factory(page).getByRole("link", { name: /needs you/i })).toBeVisible();
    await expect(factory(page).getByRole("link", { name: /idle/i })).toBeVisible();
    const longTitle = factory(page).getByRole("link", { name: /#202 Review sidebar keyboard shortcuts and navigation/ }).locator(".strong.ellipsis");
    expect(await longTitle.evaluate((title) => title.scrollWidth > title.clientWidth)).toBe(true);
    await snapshot(page, factory(page), `runs-row-states-${width}`);
  });
}

test("the other-runs link counts only hidden rows and persists as a view choice", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-other-only" });
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  await expect(all(page).getByRole("heading")).toHaveText("All runs · 1");
  await startFactoryRun(page);
  await refresh.click();
  const region = factory(page);
  await expect(region.getByRole("heading")).toHaveText("Factory runs · 1");
  await expect(region.getByText("1 other active run", { exact: false })).toBeVisible();
  await expect(region.getByText(/Keyboard shortcuts help|Review keyboard navigation/)).toHaveCount(0);
  await region.getByRole("button", { name: "All runs: show other active runs" }).click();
  await expect(all(page).getByRole("heading")).toHaveText("All runs · 2");
  await page.getByRole("tab", { name: "Overview", exact: true }).click();
  await page.getByRole("tab", { name: /^Runs/ }).click();
  await expect(all(page).getByRole("heading")).toHaveText("All runs · 2");
  const calls = (await requests(page)).length;
  await refresh.click();
  await expect.poll(async () => (await requests(page)).length).toBeGreaterThan(calls);
  await expect(all(page).getByRole("heading")).toHaveText("All runs · 2");
  await expectNoSideScroll(page);
});

test("choosing All runs survives a new Factory run and refresh", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-other-only" });
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  await all(page).getByRole("button", { name: "Factory runs", exact: true }).click();
  await expect(factory(page).getByText("No factory runs yet.")).toBeVisible();
  await factory(page).getByRole("button", { name: "All runs: show other active runs" }).click();
  await expect(all(page).getByRole("heading")).toHaveText("All runs · 1");
  await startFactoryRun(page);
  await refresh.click();
  await expect(all(page).getByRole("heading")).toHaveText("All runs · 2");
  await expect(factory(page)).toHaveCount(0);
});

test("an unsuccessful first read does not guess the view; Retry can open All runs", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-other-only", params: { activeRead: "error" } });
  const active = page.getByRole("region", { name: "Active runs", exact: true });
  await expect(active.getByRole("alert")).toContainText("Active runs did not answer.");
  await expect(factory(page)).toHaveCount(0);
  await expect(all(page)).toHaveCount(0);
  await active.getByRole("button", { name: "Retry" }).click();
  await expect(all(page).getByRole("heading")).toHaveText("All runs · 1");
});

for (const width of SIDEBAR_WIDTHS) {
  test(`${width}px unresolved focus does not dispatch runs reads`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs", width, params: { state: "held" }, waitUntilReady: false });
    await expect(page.getByRole("tab", { name: "Overview" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("checkbox", { name: "All projects" })).toBeDisabled();
    expect(await requests(page)).toEqual([]);
    await snapshot(page, page.locator("body"), `runs-unresolved-${width}`);
    await page.evaluate(() => {
      if ("__releaseSidebarState" in window && typeof window.__releaseSidebarState === "function") window.__releaseSidebarState();
      else throw new Error("Missing sidebar state release.");
    });
    await page.getByRole("tab", { name: /^Runs/ }).click();
    await expect(factory(page).getByRole("heading", { name: "Factory runs · 2" })).toBeVisible();
  });

  test(`${width}px factory pages deduplicate and include later matches`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-factory", width });
    await expect(factory(page).getByRole("heading", { name: "Factory runs · 3" })).toBeVisible();
    await expect(factory(page).getByRole("link", { name: /#199 Later page factory match/ })).toBeVisible();
    expect(await requests(page)).toContainEqual({ scope: "live", status: "active", limit: 50, projectId: "project", cursor: "50" });
    await expect(factory(page).getByText("51 other active runs", { exact: false })).toBeVisible();
    await snapshot(page, factory(page), `runs-factory-paged-${width}`);
    await factory(page).getByRole("button", { name: "All runs", exact: true }).click();
    await expect(all(page).getByRole("heading", { name: "All runs · 54" })).toBeVisible();
    await expect(all(page).getByText("Showing 50 of 54")).toBeVisible();
    await expect(all(page).getByRole("link")).toHaveCount(50);
    await page.getByRole("checkbox", { name: "All projects" }).check();
    await expect(all(page).getByRole("heading", { name: "All runs · 55" })).toBeVisible();
    await expect(all(page).getByText("Showing 50 of 55")).toBeVisible();
  });

  test(`${width}px badge caps at 99+ and Refresh updates it from another tab`, async ({ page }) => {
    await openSidebar(page, { scenario: "shell-badges", width });
    const capped = page.getByRole("tab", { name: /Runs.*99\+/ });
    await expect(capped).toBeVisible();
    await expect(all(page).getByRole("link").first()).toBeVisible();
    await snapshot(page, page.locator("body"), `runs-badge-capped-${width}`);
    await page.getByRole("tab", { name: /Inbox/ }).click();
    await page.evaluate(() => {
      if ("__setSidebarBadgeCount" in window && typeof window.__setSidebarBadgeCount === "function") window.__setSidebarBadgeCount(7);
      else throw new Error("Missing sidebar badge setter.");
    });
    await expect(capped).toBeVisible();
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect(page.getByRole("tab", { name: /Runs.*7/ })).toBeVisible();
    await snapshot(page, page.locator("body"), `runs-badge-refreshed-${width}`);
  });
}
