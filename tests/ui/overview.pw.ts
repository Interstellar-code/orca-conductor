import { expect, test, type Page } from "@playwright/test";
import { expectLook, expectNoSideScroll, openOverview, setFocus, SIDEBAR_WIDTHS } from "./harness";

test("M5 sidebar quiet-banner and Inbox sweep reason", async ({ page }) => {
  await openOverview(page, "quiet-banner");
  const body = page.locator("body");
  await expect(body.getByText("Quiet hours until 07:00: nothing new starts", { exact: true })).toBeVisible();
  await expect(body.getByRole("button", { name: /^Resume/ })).toHaveCount(0);
  await expect(body).toMatchAriaSnapshot({ name: "sidebar-quiet-banner.aria.yml" });
  await expectLook(page, body, "sidebar-quiet-banner.png");
  for (const width of SIDEBAR_WIDTHS) {
    await page.setViewportSize({ width, height: 1000 });
    await expectNoSideScroll(page);
  }
  await page.setViewportSize({ width: 480, height: 1000 });
  await page.getByRole("tab", { name: /^Inbox/ }).click();
  const waiting = body.getByRole("region", { name: "Waiting for the next sweep" });
  await expect(waiting.getByText("Quiet hours until 07:00, so the sweep waits.", { exact: true })).toBeVisible();
  await expect(body).not.toContainText(/Jev|Daily digest/);
  await expect(body).toMatchAriaSnapshot({ name: "sidebar-quiet-inbox.aria.yml" });
  await expectLook(page, waiting, "sidebar-quiet-inbox.png");
  for (const width of SIDEBAR_WIDTHS) {
    await page.setViewportSize({ width, height: 1000 });
    await expectNoSideScroll(page);
  }
});

interface Request { name: string; input: Record<string, unknown> }
interface OverviewHost {
  __overviewRequests: Request[];
  __boardOpenRequests: Record<string, unknown>[];
  __sidebarActions: Request[];
  __runDetailRequests: { runId: string }[];
  __overviewChanged(): void;
  __recordDirectRun(): void;
  __holdOverview(method: string, projectId?: string): number;
  __releaseOverview(id: number, value?: unknown): void;
  __holdSidebarState(): void;
  __releaseSidebarState(): void;
  __disableOverviewCard(id: string): void;
  __removeOverviewCard(id: string): void;
}
const panel = (page: Page) => page.getByRole("tabpanel", { name: "Overview" });
const tab = (page: Page, name: string) => page.getByRole("tab", { name: new RegExp(`^${name}(?:\\s|$)`) });
const pause = (page: Page) => page.getByRole("button", { name: "Pause the factory", exact: true });
const resume = (page: Page) => page.getByRole("button", { name: "Resume the factory", exact: true });
const banner = (page: Page) => page.getByRole("status").filter({ hasText: "Factory paused. Nothing new starts; running teams finish their stage." });
const refresh = (page: Page) => page.getByRole("button", { name: "Refresh", exact: true });
const requests = (page: Page) => page.evaluate(() => (window as unknown as OverviewHost).__overviewRequests);
const selectReads = (rows: Request[]) => rows.filter(({ name, input }) => ["api.factorySummary", "api.workstreams", "api.events"].includes(name) || input.actionableOnly === true);
const writes = (rows: Request[]) => rows.filter(({ name }) => ["api.pause", "api.resume"].includes(name));
const changes = (page: Page) => page.evaluate(() => (window as unknown as OverviewHost).__overviewChanged());
const hold = (page: Page, method: string, projectId?: string) => page.evaluate(({ method, projectId }) => (window as unknown as OverviewHost).__holdOverview(method, projectId), { method, projectId });
const release = (page: Page, id: number, value?: unknown) => page.evaluate(({ id, value }) => (window as unknown as OverviewHost).__releaseOverview(id, value), { id, value });
const exportCard = (page: Page) => panel(page).getByRole("button", { name: /#131 Export to CSV/ });
const status = (paused: boolean, pausedSince: string | null, heldCount: number) => ({
  ok: true, projectId: "project", paused, pausedSince, heldCount, sweep: { state: "off", pausedReason: paused ? "paused" : null },
});
test("Worker change bursts stay within the Orca frame budget and refresh the final change", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    // Match the Orca bridge's sliding window. Rejected calls do not spend budget.
    const admitted: number[] = [];
    Object.defineProperty(window, "orca", {
      configurable: true,
      set(host: Window["orca"]) {
        const request = host.plugin.request.bind(host.plugin);
        host.plugin.request = async function<T>(name: string, input?: unknown, options?: { timeoutMs?: number }) {
          const now = performance.now();
          while (admitted.length && admitted[0]! <= now - 10_000) admitted.shift();
          if (admitted.length >= 120) throw new Error("Too many requests.");
          admitted.push(now);
          return request<T>(name, input, options);
        };
        Object.defineProperty(window, "orca", { value: host });
      },
    });
  });
  await openOverview(page, "targets");
  await expect(exportCard(page)).toBeVisible();
  for (let i = 0; i < 20; i++) {
    await changes(page);
    await page.clock.runFor(400);
  }
  await expect(page.getByText(/Too many requests\./)).toHaveCount(0);
  await page.evaluate(() => {
    const host = window as unknown as OverviewHost;
    host.__removeOverviewCard("escalation:W00000131:2026-12-08T14:00:00.000Z");
    host.__overviewChanged();
  });
  await page.clock.runFor(2_100);
  await expect(exportCard(page)).toHaveCount(0);
});

test("opens Factory Board Activity for the focused project and surfaces navigation errors", async ({ page }) => {
  await openOverview(page, "board");
  await panel(page).getByRole("button", { name: "Open Activity", exact: true }).click();
  await expect(panel(page).getByRole("alert")).toContainText("Board refused");
  expect(await page.evaluate(() => (window as unknown as OverviewHost).__boardOpenRequests))
    .toEqual([{ projectId: "project", route: { tab: "activity" } }]);
});

const scenes = ["board", "quiet", "long-text", "no-project", "all-projects", "paused", "pause-fails", "resume-fails", "status-unreadable",
  "project-switch", "section-errors", "loading", "hung-section", "activity-pages", "incomplete", "targets", "actionable-cap", "card-variants",
  "duplicate-project-teams", "pending-brief", "combined-header", "shortcuts",
  "activity-sweeps", "direct-only", "direct-many", "direct-error"] as const;

for (const width of SIDEBAR_WIDTHS) for (const scene of scenes) {
  test(`${scene} at ${width}px`, async ({ page }) => {
    await openOverview(page, scene, width, scene === "shortcuts" ? { inbox: "board" } : {});
    await expect(page.getByRole("checkbox", { name: "All projects" })).toBeEnabled();
    const selected = scene === "pending-brief" ? "Runs" : "Overview";
    await expect(tab(page, selected)).toHaveAttribute("aria-selected", "true");
    if (scene === "pending-brief") {
      await expect(page.getByRole("button", { name: /Confirm/ })).toBeVisible();
      expect(selectReads(await requests(page))).toEqual([]);
    } else if (scene === "no-project") {
      await expect(panel(page).getByText("No project is focused. Focus a project or select All projects.")).toBeVisible();
      expect(await requests(page)).toEqual([]);
      await expect(pause(page)).toHaveCount(0);
    } else if (scene === "status-unreadable") {
      await expect(page.getByRole("alert").filter({ hasText: "Stored state is unreadable." })).toBeVisible();
      await expect(pause(page)).toHaveCount(0);
    } else if (["paused", "resume-fails", "combined-header", "shortcuts", "project-switch"].includes(scene)) {
      await expect(banner(page)).toContainText("Paused 30 min ago · 2 held");
    } else await expect(pause(page)).toBeEnabled();

    switch (scene) {
      case "quiet":
        await expect(panel(page).getByText("0", { exact: true })).toHaveCount(4);
        await expect(panel(page).getByText("Nothing waiting on you", { exact: true })).toBeVisible();
        await expect(panel(page).getByText("No recent activity.")).toBeVisible();
        await expect(panel(page).getByText("No teams are in use yet.")).toBeVisible();
        break;
      case "pause-fails":
        await pause(page).click();
        await expect(page.getByRole("alert")).toContainText("The factory could not be paused: Pause was refused.");
        await expect(pause(page)).toBeEnabled();
        expect(writes(await requests(page))).toEqual([{ name: "api.pause", input: { projectId: "project" } }]);
        break;
      case "resume-fails":
        await resume(page).click();
        await expect(page.getByRole("alert")).toContainText("The factory could not be resumed: Resume was refused.");
        await expect(resume(page)).toBeEnabled();
        expect(writes(await requests(page))).toEqual([{ name: "api.resume", input: { projectId: "project" } }]);
        break;
      case "section-errors":
        await expect(panel(page).getByRole("alert")).toHaveCount(4);
        break;
      case "incomplete":
        await expect(panel(page).getByRole("alert")).toHaveCount(2);
        await expect(panel(page).getByRole("heading", { name: "Waiting on you", exact: true })).toBeVisible();
        await expect(panel(page).getByText("idle", { exact: true })).toHaveCount(0);
        break;
      case "loading":
        await expect(panel(page).getByRole("status")).toHaveCount(4);
        await expect(panel(page).getByText("0", { exact: true })).toHaveCount(0);
        break;
      case "hung-section":
        await expect(panel(page).getByRole("status")).toHaveText("Loading Factory summary…");
        await expect(panel(page).getByRole("alert")).toHaveCount(1);
        await expect(panel(page).getByText("#142 Started Build", { exact: true })).toBeVisible();
        break;
      case "all-projects": case "duplicate-project-teams":
        await expect(panel(page).getByRole("heading", { name: "web · Shared", exact: true })).toBeVisible();
        await expect(panel(page).getByRole("heading", { name: "support · Shared", exact: true })).toBeVisible();
        await expect(panel(page).getByText("qa-live", { exact: true })).toHaveCount(2);
        await expect(panel(page).getByRole("button", { name: "Add to inbox" })).toHaveCount(0);
        expect(await requests(page)).toContainEqual({ name: "api.events", input: { scope: { allProjects: true }, limit: 20 } });
        break;
      case "no-project": case "pending-brief": break;
      default:
        await expect(panel(page).getByRole("heading", { name: "Waiting on you · 4" })).toBeVisible();
        await expect(panel(page).getByText("Oldest 3 h ago")).toBeVisible();
        await expect(exportCard(page)).toBeVisible();
        await expect(panel(page).getByText("#142 Started Build", { exact: scene !== "long-text" })).toBeVisible();
        if (scene !== "direct-only") await expect(panel(page).getByRole("heading", { name: "Shared", exact: true })).toBeVisible();
        if (scene === "board") {
          await expect(panel(page).locator("dl dd")).toHaveText(["4", "3", "12", "1"]);
          const tiles = await panel(page).locator("dl dt").evaluateAll((labels) => labels.map((label) => {
            const tile = label.parentElement!.getBoundingClientRect();
            const value = label.nextElementSibling!.getBoundingClientRect();
            const text = document.createRange();
            text.selectNodeContents(label);
            return { width: tile.width, height: tile.height, valueOffset: value.top - tile.top, lines: text.getClientRects().length };
          }));
          expect(tiles.map(({ lines }) => lines)).toEqual([1, 1, 1, 1]);
          expect(new Set(tiles.map(({ width, height, valueOffset }) => `${width}:${height}:${valueOffset}`)).size).toBe(1);
          expect(selectReads(await requests(page))).toEqual(expect.arrayContaining([
            { name: "api.factorySummary", input: { projectId: "project" } },
            { name: "api.approvals", input: { projectId: "project", filter: "all", actionableOnly: true, limit: 3 } },
            { name: "api.workstreams", input: { projectId: "project" } },
            { name: "api.events", input: { scope: { projectId: "project" }, limit: 20 } },
          ]));
          await expect(panel(page).getByText("#11 Legacy factory item")).toHaveCount(0);
        }
        if (scene === "long-text") {
          const text = panel(page).getByText(/#142 Started Build longandunbroken/);
          expect(await text.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
          const link = panel(page).getByRole("link", { name: /plan-build/ });
          await link.focus();
          await expect(link).toBeFocused();
        }
        if (scene === "card-variants") {
          await expect(panel(page).getByRole("button", { name: /Settings page layout/ })).toContainText(/shot/i);
          await expect(panel(page).getByRole("button", { name: /Dark mode toggle/ })).toContainText("docs/plans/approved-start.md");
        }
        if (scene === "targets" || scene === "actionable-cap") await expect(panel(page).getByText(/Older read-only card/)).toHaveCount(0);
        if (scene === "activity-pages") await expect(panel(page).getByText("Hidden factory event")).toHaveCount(0);
        if (scene === "activity-sweeps") {
          const rows = panel(page).locator("[title]").filter({ hasText: /Shipped the export fix|Intake sweep ran|Started Build|Waiting for a UI check/ });
          await expect(rows).toHaveText(["#128 Shipped the export fix", "Intake sweep ran · nothing new", "#142 Started Build", "#138 Waiting for a UI check"]);
        }
        if (scene === "direct-only" || scene === "direct-many") {
          const overview = panel(page);
          await expect(overview.getByRole("heading", { name: "Direct runs", exact: true })).toBeVisible();
          await expect(overview.getByRole("link", { name: /Keyboard shortcuts help/ })).toHaveText(/Keyboard shortcuts help.*web.*needs you.*3 h/i);
          await expect(overview.getByText("No teams are in use yet.")).toHaveCount(0);
          if (scene === "direct-many") {
            await expect(overview.getByRole("link", { name: /plan-build/ })).toBeVisible();
            await expect(overview.getByRole("link", { name: /Review draft/ })).toHaveCount(4);
            await expect(overview.getByText("1 more direct run", { exact: false })).toBeVisible();
          }
        }
        if (scene === "direct-error") {
          await expect(panel(page).getByRole("alert")).toContainText("Could not load Direct runs: Active runs did not answer.");
          await expect(panel(page).getByRole("link", { name: /plan-build/ })).toBeVisible();
          await expect(panel(page).getByText("No teams are in use yet.")).toHaveCount(0);
        }
    }
    if (selected === "Overview") await expect(panel(page).getByRole("link", { name: /^(Workstreams|Activity|Open factory)$/i })).toHaveCount(0);
    await expect(page.getByText(/\bJev\b/)).toHaveCount(0);
    if (scene === "combined-header") {
      await expect(page.getByRole("button", { name: "Terminal request" })).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("button", { name: "Open factory", exact: true })).toBeInViewport({ ratio: 1 });
      expect((await resume(page).boundingBox())?.width).toBe(28);
    }
    await expectNoSideScroll(page);
    await expect(page.locator("body")).toMatchAriaSnapshot({ name: `overview/${scene}-${width}.aria.yml` });
    // Preserve the tested width but capture the sections below the fold.
    const height = await page.locator(".staged-sidebar").evaluate((sidebar) => sidebar.scrollHeight);
    await page.setViewportSize({ width, height });
    await expectLook(page, page.locator("body"), ["overview", `${scene}-${width}.png`]);
    if (scene === "direct-only") {
      await panel(page).getByRole("link", { name: /Keyboard shortcuts help/ }).click();
      await expect(page).toHaveURL(/run-harness\.html\?run=outcome-active&theme=dark$/);
      await expect.poll(() => page.evaluate(() => (window as unknown as OverviewHost).__runDetailRequests)).toContainEqual({ runId: "outcome-active" });
    }
    if (scene === "direct-many") {
      await panel(page).getByRole("button", { name: "Runs", exact: true }).click();
      await expect(tab(page, "Runs")).toHaveAttribute("aria-selected", "true");
    }
    if (scene === "direct-error") {
      await panel(page).getByRole("alert").getByRole("button", { name: "Retry" }).click();
      await expect(panel(page).getByRole("link", { name: /Keyboard shortcuts help/ })).toBeVisible();
      await expect(panel(page).getByRole("link", { name: /plan-build/ })).toBeVisible();
    }
  });
}

test("Paused header follows every tab and reads after exact focused writes in All projects", async ({ page }) => {
  await openOverview(page, "paused");
  for (const name of ["Inbox", "Approvals", "Runs", "Overview"]) {
    await tab(page, name).click();
    await expect(banner(page)).toContainText("2 held");
  }
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(resume(page)).toBeEnabled();
  const old = await hold(page, "factoryStatus", "project");
  const before = (await requests(page)).filter(({ name }) => name === "api.factoryStatus").length;
  await changes(page);
  await expect.poll(async () => (await requests(page)).filter(({ name }) => name === "api.factoryStatus").length).toBe(before + 1);
  const write = await hold(page, "resume", "project");
  await banner(page).getByRole("button", { name: "Resume", exact: true }).click();
  await expect(resume(page)).toHaveAttribute("aria-busy", "true");
  await expect(banner(page).getByRole("button", { name: "Resume", exact: true })).toBeDisabled();
  await resume(page).dispatchEvent("click");
  await release(page, write);
  await expect(pause(page)).toBeEnabled();
  await release(page, old, status(true, "2026-12-08T15:00:00Z", 44));
  await expect(banner(page)).toHaveCount(0);
  await pause(page).click();
  await expect(banner(page)).toContainText("Paused 1 min ago · 2 held");
  expect(writes(await requests(page))).toEqual([{ name: "api.resume", input: { projectId: "project" } }, { name: "api.pause", input: { projectId: "project" } }]);
});

test("all-projects live teams shows failed inventory without hiding healthy projects", async ({ page }) => {
  await openOverview(page, "all-projects", 480, { teamsPartial: "1" });
  const overview = panel(page);
  await expect(overview.getByRole("heading", { name: "web · Shared", exact: true })).toBeVisible();
  await expect(overview.getByRole("heading", { name: "support · Shared", exact: true })).toHaveCount(0);
  await expect(overview.getByRole("alert")).toContainText("support: Could not read .conductor/teams/ (ENOTDIR).");
  await expectNoSideScroll(page);
  await expectLook(page, overview, "overview-partial-teams-480.png");
});

test("A→B→A holds the write guard, rebinds readback, and discards obsolete status", async ({ page }) => {
  await openOverview(page, "project-switch");
  await expect(resume(page)).toBeEnabled();
  const write = await hold(page, "resume", "project");
  await resume(page).click();
  await page.evaluate(() => (window as unknown as OverviewHost).__holdSidebarState());
  const setOther = setFocus(page, "other");
  await expect(page.getByRole("checkbox", { name: "All projects" })).toBeDisabled();
  await expect(resume(page)).toHaveCount(0);
  await expect(pause(page)).toHaveCount(0);
  await page.evaluate(() => (window as unknown as OverviewHost).__releaseSidebarState());
  await setOther;
  await expect(pause(page)).toBeEnabled();
  await setFocus(page, "main");
  const statuses = async () => (await requests(page)).filter(({ name }) => name === "api.factoryStatus").map(({ input }) => input.projectId);
  expect(await statuses()).toEqual(["project", "other-project"]);
  const old = await hold(page, "factoryStatus", "project");
  await release(page, write);
  await expect.poll(statuses).toEqual(["project", "other-project", "project"]);
  await changes(page);
  await refresh(page).click();
  expect(await statuses()).toEqual(["project", "other-project", "project"]);
  await setFocus(page, "other");
  await expect(pause(page)).toBeEnabled();
  const current = await hold(page, "factoryStatus", "project");
  await setFocus(page, "main");
  await expect.poll(statuses).toEqual(["project", "other-project", "project", "other-project", "project"]);
  await release(page, old, status(false, null, 47));
  await expect(pause(page)).toHaveCount(0);
  await expect(resume(page)).toHaveCount(0);
  await release(page, current, status(true, "2026-12-08T16:50:00Z", 7));
  await expect(banner(page)).toContainText("Paused 10 min ago · 7 held");
  expect(writes(await requests(page))).toEqual([{ name: "api.resume", input: { projectId: "project" } }]);
});

test("Transport loss is distinct; status Retry never repeats a write", async ({ page }) => {
  await openOverview(page, "pause-fails", 480, { write: "lost" });
  const readback = await hold(page, "factoryStatus", "project");
  await pause(page).click();
  await release(page, readback, { ok: false, error: { message: "Readback failed." } });
  await expect(page.getByText(/Could not reach the factory control: The control reply was lost/)).toBeVisible();
  await expect(page.getByText(/Could not read factory status: Readback failed/)).toBeVisible();
  await expect(pause(page)).toBeDisabled();
  await page.getByRole("alert").filter({ hasText: "Readback failed" }).getByRole("button", { name: "Retry" }).click();
  await expect(pause(page)).toBeEnabled();
  expect(writes(await requests(page))).toHaveLength(1);
});

test("Retry is independent of a hung read; one Refresh restarts each read and discards the old generation", async ({ page }) => {
  await openOverview(page, "hung-section");
  await panel(page).getByRole("alert").getByRole("button", { name: "Retry" }).click();
  await expect(exportCard(page)).toBeVisible();
  await expect(panel(page).getByRole("status")).toHaveText("Loading Factory summary…");
  const before = selectReads(await requests(page));
  await refresh(page).click();
  await expect(panel(page).locator("dl dd")).toHaveText(["4", "3", "12", "1"]);
  const after = selectReads(await requests(page));
  expect(after.slice(before.length)).toHaveLength(4);
  await release(page, 1, { scope: { projectId: "project", allProjects: false }, intake: 99 });
  await expect(panel(page).locator("dl dd")).toHaveText(["4", "3", "12", "1"]);
});

test("Activity drains sparse history using exact cursors without queuing a scan", async ({ page }) => {
  await openOverview(page, "activity-pages", 480, { activityHold: "1" });
  const eventReads = async () => (await requests(page)).filter(({ name }) => name === "api.events").map(({ input }) => input);
  await expect.poll(eventReads).toHaveLength(1);
  await changes(page);
  await release(page, 1);
  await expect(panel(page).getByText("#57 Routed to Support", { exact: true })).toBeVisible();
  expect(await eventReads()).toEqual([{ scope: { projectId: "project" }, limit: 20 },
    ...[1981, 1781, 1581, 1381, 1181].map((id) => ({ scope: { projectId: "project" }, limit: 200, before: `2026-12-${id}` }))]);
  expect(await panel(page).locator("[title^='#']").filter({ hasText: /Shipped the export fix|Started Build|Waiting for a UI check|Routed to Support/ }).allTextContents())
    .toEqual(["#128 Shipped the export fix", "#142 Started Build", "#138 Waiting for a UI check", "#57 Routed to Support"]);
});

test("a starting direct team opens Board Runs, then appears once as a recorded run", async ({ page }) => {
  await openOverview(page, "starting-direct", 480, { boardOpen: "ready" });
  const row = panel(page).getByRole("link", { name: /Review infrastructure/ });
  await expect(row).toBeVisible();
  await expect(panel(page).getByText("No teams are in use yet.")).toHaveCount(0);
  await expect(panel(page)).toMatchAriaSnapshot({ name: "overview/starting-direct-480.aria.yml" });
  await expectLook(page, panel(page), ["overview", "starting-direct-480.png"]);
  await row.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as OverviewHost).__boardOpenRequests))
    .toContainEqual({ projectId: "project", route: { tab: "runs", run: "lead:starting-direct" } });
  await page.evaluate(() => (window as unknown as OverviewHost).__recordDirectRun());
  await refresh(page).click();
  await expect(row).toContainText("working");
  await expect(row).toHaveCount(1);
  await row.click();
  await expect(page).toHaveURL(/run-harness\.html\?run=outcome-active/);
});

test("All projects groups direct runs by project and caps the combined list", async ({ page }) => {
  await openOverview(page, "direct-many");
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(panel(page).getByRole("heading", { name: "web · Direct runs" })).toBeVisible();
  await expect(panel(page).getByRole("heading", { name: "support · Direct runs" })).toBeVisible();
  await expect(panel(page).getByRole("link", { name: /Triage login reports/ })).toBeVisible();
  await expect(panel(page).getByRole("link", { name: /Review draft/ })).toHaveCount(3);
  await expect(panel(page).getByText("2 more direct runs", { exact: false })).toBeVisible();
});

test("Activity exhaustion includes legacy events only in aggregate, even with no focused workspace", async ({ page }) => {
  await openOverview(page, "all-projects", 480, { activity: "sparse", focus: "none" });
  await expect(panel(page).getByText("#11 Legacy factory item")).toBeVisible();
  await expect(pause(page)).toHaveCount(0);
  await setFocus(page, "main");
  await page.getByRole("checkbox", { name: "All projects" }).uncheck();
  await expect(panel(page).getByText("#128 Shipped the export fix")).toBeVisible();
  await expect(panel(page).getByText("#11 Legacy factory item")).toHaveCount(0);
  expect((await requests(page)).filter(({ name }) => name === "api.events").every(({ input }) => !input.before)).toBe(true);
});

for (const target of ["present", "missing", "disabled"] as const) test(`Exact off-page approval target: ${target}`, async ({ page }) => {
  await openOverview(page, "targets");
  await expect(exportCard(page)).toBeVisible();
  await tab(page, "Approvals").click();
  await page.getByRole("button", { name: "Plans", exact: true }).click();
  await tab(page, "Overview").click();
  const id = "escalation:W00000131:2026-12-08T14:00:00.000Z";
  await expect(exportCard(page)).toBeVisible();
  await page.evaluate(({ id, target }) => {
    const host = window as unknown as OverviewHost;
    if (target === "missing") host.__removeOverviewCard(id);
    if (target === "disabled") host.__disableOverviewCard(id);
  }, { id, target });
  await panel(page).getByRole("link", { name: /qa-live/ }).click();
  const approvals = page.getByRole("tabpanel", { name: /^Approvals/ });
  if (target === "missing") await expect(approvals.getByText("Could not find that approval in the selected projects.")).toBeVisible();
  else {
    const card = approvals.getByRole("article", { name: /#131 Export to CSV/ });
    await expect(card).toBeFocused();
    if (target === "disabled") {
      await expect(card.getByRole("button", { name: "Retry", exact: true })).toBeDisabled();
      await expect(card.getByRole("button", { name: "Take over" })).toBeDisabled();
    }
  }
  expect(await requests(page)).toContainEqual({ name: "api.approvals", input: { projectId: "project", filter: "all", cardId: id } });
  expect((await requests(page)).some(({ name }) => /Card$|api\.resume|api\.pause/.test(name))).toBe(false);
});

test("Run report uses the exact worker target; a refusal stays inline", async ({ page }) => {
  await openOverview(page, "targets", 480, { report: "fail" });
  await expect(panel(page).getByRole("link", { name: /triage/ })).toHaveCount(0);
  await panel(page).getByRole("link", { name: /plan-build/ }).click();
  await expect(page.getByRole("alert")).toContainText("Could not open the run report: Orca refused to open the run report.");
  expect(await requests(page)).toContainEqual({ name: "api.openReport", input: { runId: "factory-round-2-checks" } });
  await openOverview(page, "targets");
  await panel(page).getByRole("link", { name: /plan-build/ }).click();
  await expect(page).toHaveURL(/run-harness\.html\?run=factory-round-2-checks&theme=dark$/);
  await expect.poll(() => page.evaluate(() => (window as unknown as OverviewHost).__runDetailRequests)).toContainEqual({ runId: "factory-round-2-checks" });
});

for (const mode of ["ended", "confirmed", "sibling", "nonselected"]) test(`A ${mode} brief does not take initial selection`, async ({ page }) => {
  await openOverview(page, "pending-brief", 480, { brief: mode });
  await expect(panel(page).locator("dl dd")).toHaveText(["4", "3", "12", "1"]);
});

test("An explicit early tab choice wins over a later pending brief", async ({ page }) => {
  await openOverview(page, "pending-brief", 480, { state: "held" });
  await tab(page, "Inbox").click();
  await page.evaluate(() => (window as unknown as OverviewHost).__releaseSidebarState());
  await expect(page.getByRole("checkbox", { name: "All projects" })).toBeEnabled();
  await expect(tab(page, "Inbox")).toHaveAttribute("aria-selected", "true");
});

test("Repeated Start a run shortcuts focus the retained draft without launching", async ({ page }) => {
  await openOverview(page, "shortcuts");
  await expect(banner(page)).toBeVisible();
  const request = page.getByRole("textbox", { name: "What should the team do?" });
  for (let repetition = 0; repetition < 2; repetition++) {
    await panel(page).getByRole("button", { name: "Start a run" }).click();
    await expect(request).toBeFocused();
    if (repetition === 0) await request.fill("Retained draft");
    else await expect(request).toHaveValue("Retained draft");
    await tab(page, "Overview").click();
  }
  expect(await page.evaluate(() => (window as unknown as OverviewHost).__sidebarActions.filter(({ name }) => name === "api.start"))).toEqual([]);
});
