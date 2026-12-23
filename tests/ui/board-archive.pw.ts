import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import type {} from "../../dev/board-harness";
import type { ArchiveDetail } from "../../src/shared/board-views";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectNoSideScroll } from "./harness";
import { checkHistory, evidenceCalls, evidenceLook, historyStates, withMediaHost } from "./evidence-harness";

for (const suffix of [...historyStates, "-open-unavailable"]) for (const theme of ["dark", "light"] as const) {
  const scene = `evidence${suffix}` as const;
  test(`Archive ${scene} ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { feature: "archive", tab: "archive", scenario: scene, theme });
    const detail = page.locator(".ba-detail");
    await page.getByRole("button", { name: /Intake through Orca automations/ }).first().click();
    await expect(detail).toContainText(suffix === "-error" || suffix === "-retired" ? "automation log" : "UI check · 9 screenshots");
    await detail.getByRole("tab", { name: "Decisions and checks" }).click();
    const panel = detail.getByRole("tabpanel", { name: "Decisions and checks" });
    await checkHistory(panel, suffix, "archive");
    if (suffix === "-open-unavailable") await expect(panel.getByRole("button", { name: /Open screenshot: 1/ })).toBeDisabled();
    await evidenceLook(panel, `archive-${scene}`, [...BOARD_WIDTHS, 560, 480, 400], theme);
    if (suffix === "-error") {
      await panel.getByRole("button", { name: "Retry" }).click();
      await checkHistory(panel, "", "archive");
    }
    if (suffix.endsWith("-deleted")) {
      await page.getByRole("button", { name: "Export ▾" }).click();
      const menu = page.getByRole("menu");
      const item = menu.getByRole("menuitem", { name: "Screenshots (folder)" });
      await expect(item).toBeDisabled();
      await expect(item).toHaveAccessibleDescription("Deleted on 14 Jan: Settings › Archive deletes screenshots after 30 days.");
      await evidenceLook(menu, `archive-${scene}-menu`, BOARD_WIDTHS, theme);
    }
    expect(errors).toEqual([]);
  });
}

test("Archive evidence-sent-back opens the right file for each task and attempt", async ({ page }) => {
  const scenario = "evidence-sent-back";
  await withMediaHost(page, scenario, async host => {
    await openBoardPage(page, { feature: "archive", tab: "archive", scenario });
    await page.getByRole("button", { name: /Intake through Orca automations/ }).first().click();
    await page.getByRole("tab", { name: "Decisions and checks" }).click();
    const panel = page.getByRole("tabpanel", { name: "Decisions and checks" });
    await checkHistory(panel, "-sent-back", "archive");
    for (const title of ["T3 · UI check · try 2", "T4 · UI check · try 1"]) {
      const row = panel.locator(".stack").filter({ has: page.getByText(title, { exact: true }) });
      await row.getByRole("button", { name: "Open screenshot: Appearance saved" }).click();
    }
    await panel.getByRole("button", { name: /12 s recording/ }).click();
    await expect.poll(() => host.opened).toEqual(["E5.png", "E6.png", "E4.webm"].map(file => join(host.folder, file)));
    expect(await evidenceCalls(page, "evidenceOpen")).toEqual(["E5", "E6", "E4"].map(id => ({ runId: "R8B9E4100", id })));
    await expect(panel.getByRole("alert")).toHaveCount(0);
  });
});

for (const scene of ["evidence-none", "evidence-export", "evidence-export-fails", "evidence-reveal-unavailable"] as const) {
  for (const theme of ["dark", "light"] as const) test(`Archive ${scene} ${theme}`, async ({ page }) => {
    await withMediaHost(page, scene, async host => {
      await openBoardPage(page, { feature: "archive", tab: "archive", scenario: scene, theme });
      await page.getByRole("button", { name: /Intake through Orca automations/ }).first().click();
      await page.getByRole("button", { name: "Export ▾" }).click();
      const menu = page.getByRole("menu");
      const item = menu.getByRole("menuitem", { name: "Screenshots (folder)", exact: true });
      const disabled = scene === "evidence-none" || scene.endsWith("unavailable");
      if (disabled) {
        await expect(item).toBeDisabled();
        await expect(menu).toContainText(scene === "evidence-none" ? "No screenshots were kept for this run." : "Opening the screenshots folder is unavailable on this Mac.");
      } else {
        await expect(item).toBeEnabled();
        await expect(item).toHaveAccessibleDescription("Open in Finder");
      }
      await evidenceLook(menu, `archive-${scene}`, BOARD_WIDTHS, theme);
      if (!disabled) {
        await item.click();
        await expect(page.getByText(scene.endsWith("fails") ? "Finder could not reveal this folder." : "Opened the screenshots folder for R8B9E4100.")).toBeVisible();
      }
      expect(await evidenceCalls(page, "evidenceReveal")).toEqual(disabled ? [] : [{ runId: "R8B9E4100" }]);
      if (scene.endsWith("unavailable")) {
        expect(await host.request("api.evidenceReveal", { runId: "R8B9E4100" })).toMatchObject({ ok: false, error: expect.stringContaining("unavailable") });
      }
      expect(host.revealed).toEqual(disabled ? [] : [host.folder]);
      expect(host.opened).toEqual([]);
    });
  });
}

type HarnessRequests = { __boardRequests: { name: string; input: { q?: string; cursor?: string; endedAfter?: string } }[] };
async function archiveRequests(page: Page) {
  return page.evaluate(() => {
    const harness = window as unknown as HarnessRequests;
    return harness.__boardRequests.filter(({ name }) => name === "api.archiveRuns").map(({ input }) => input);
  });
}

test("pagination keeps its cutoff and cannot use an old cursor while a filter loads", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", production: true, archive: "paged" });
  const more = page.getByRole("button", { name: "Load more runs" });
  await expect(page.getByText("Showing 50 of 52 ended runs")).toBeVisible();
  const initialCutoff = (await archiveRequests(page))[0].endedAfter;
  expect(initialCutoff).toBeTruthy();
  await page.clock.setFixedTime(new Date("2026-12-08T17:05:00Z"));
  await more.click();
  await expect(page.getByText("Showing 52 of 52 ended runs")).toBeVisible();
  expect((await archiveRequests(page)).find(({ cursor }) => cursor)?.endedAfter).toBe(initialCutoff);
  await page.getByRole("combobox", { name: "Sort" }).selectOption("oldest");
  await expect(more).toBeEnabled();
  const search = page.getByRole("textbox", { name: /Search the archive/ });
  await search.fill("sidebar");
  await expect.poll(async () => (await archiveRequests(page)).some(({ q }) => q === "sidebar")).toBe(true);
  await expect(more).toBeDisabled();
  await page.evaluate(() => window.__boardFixture.releaseArchiveSearch());
  await expect(page.getByText("Showing 1 of 1 ended runs")).toBeVisible();
  await expect(more).toHaveCount(0);
  await search.fill("no matching record");
  await expect(page.getByText("No run matches")).toBeVisible();
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(search).toHaveValue("");
  await expect(page.getByRole("combobox", { name: "Sort" })).toHaveValue("newest");
  await expect(page.getByText("Showing 50 of 52 ended runs")).toBeVisible();
});

test("historical links reveal an off-page run and preserve selection and tabs during refresh", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", production: true, archive: "paged", width: 1100 });
  const archive = page.getByRole("region", { name: "Archive", exact: true });
  const heading = archive.getByRole("heading", { name: "Original intake", exact: true });
  await archive.getByRole("button", { name: /Original run/ }).click();
  await expect(heading).toBeVisible();
  await expect(archive.getByRole("combobox", { name: "Ended" })).toHaveValue("any");
  await expect(archive.getByRole("button", { name: /Original intake/, pressed: true })).toBeVisible();
  await archive.getByRole("tab", { name: "Members" }).press("ArrowRight");
  const tasks = archive.getByRole("tabpanel", { name: "Tasks" });
  await expect(tasks).toContainText("Route intake");
  const requestsBeforeRefresh = (await archiveRequests(page)).length;
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect.poll(async () => (await archiveRequests(page)).length).toBeGreaterThan(requestsBeforeRefresh);
  await expect(archive.getByRole("button", { name: "Load more runs" })).toBeEnabled();
  await expect(heading).toBeVisible();
  await expect(tasks).toContainText("Route intake");
  await archive.getByRole("button", { name: "Retention →" }).click();
  await expect(page.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Archive", exact: true })).toHaveAttribute("aria-current", "page");
  const back = page.getByRole("button", { name: "Back to Archive" });
  await back.click();
  await expect(heading).toBeVisible();
  await archive.getByRole("button", { name: "Development › Build →", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Build", exact: true })).toBeVisible();
  await back.click();
  await archive.getByRole("button", { name: "plan-build →", exact: true }).click();
  await expect(page.getByRole("region", { name: "Teams", exact: true }).getByRole("heading", { name: "Lead", exact: true })).toBeVisible();
  await back.click();
  await expect(heading).toBeVisible();
  await archive.getByRole("switch", { name: "Group by work item" }).click();
  await expect(archive.getByRole("heading", { name: "#41 Intake through Orca automations · 2 runs" })).toBeVisible();
  await expect(archive.getByRole("button", { name: /Planning.*plan-review/ })).toBeVisible();
  await expectNoSideScroll(page);
});

test("Back to Archive restores the selected run rather than the run opened from Runs", async ({ page }) => {
  await openBoardPage(page, { tab: "runs", production: true, archive: "paged", width: 1100 });
  await page.getByRole("button", { name: /Fix sidebar/ }).click();
  await page.getByRole("button", { name: "Open in Archive" }).click();
  const archive = page.getByRole("region", { name: "Archive", exact: true });
  const sidebar = archive.getByRole("heading", { name: "Sidebar navigation loses the selected tab after refresh", exact: true });
  await expect(sidebar).toBeVisible();

  await archive.getByRole("button", { name: /Intake through Orca automations/ }).click();
  await archive.getByRole("button", { name: "Development › Planning →", exact: true }).click();
  await expect(page.getByRole("region", { name: "Workstreams", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back to Archive" }).click();
  await expect(archive.getByRole("heading", { name: "Intake through Orca automations", exact: true })).toBeVisible();
  await expect(archive.getByRole("button", { name: /Intake through Orca automations/, pressed: true })).toBeVisible();

  await page.evaluate(() => window.__boardFixture.routeTo({ tab: "archive", run: "R38" }));
  await expect(sidebar).toBeVisible();
});

test("a narrow Archive deep link opens detail and Back restores the selected row", async ({ page }) => {
  let release!: () => void;
  const waitForBack = new Promise<void>(resolve => { release = resolve; });
  await page.exposeFunction("__waitForArchiveBack", () => waitForBack);
  await page.addInitScript(() => {
    Object.defineProperty(window, "orca", {
      configurable: true,
      set(frame: Window["orca"]) {
        const request = frame.plugin.request.bind(frame.plugin);
        const bridge = window as unknown as { __waitForArchiveBack(): Promise<void> };
        frame.plugin.request = async <T>(name: string, input?: unknown, options?: { timeoutMs?: number }) => {
          if (name === "api.archiveRuns" && input && typeof input === "object" && !("endedAfter" in input)) await bridge.__waitForArchiveBack();
          return request<T>(name, input, options);
        };
        Object.defineProperty(window, "orca", { value: frame });
      },
    });
  });
  await openBoardPage(page, { tab: "archive", production: true, archive: "paged", width: 720 });
  await expect(page.getByRole("heading", { name: "Archive", exact: true })).toBeVisible();
  await page.evaluate(() => window.__boardFixture.routeTo({ tab: "archive", run: "R40" }));
  await expect(page.getByRole("heading", { name: "Original intake", exact: true })).toBeVisible();
  const back = page.getByRole("button", { name: "← Back to list" });
  await expect(back).toBeFocused();
  await back.click();
  await expect(page.getByRole("heading", { name: "Original intake", exact: true })).toBeHidden();
  release();
  await expect(page.getByRole("button", { name: /Original intake/, pressed: true })).toBeFocused();
  await expectNoSideScroll(page);
});

test("Archive shows waiting and the current stage even before it has an ended run", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", production: true, archive: "waiting-checks" });
  await expect(page.getByText("Now: Waiting · verify-release", { exact: true })).toBeVisible();
});

test("Archive distinguishes no history from a filter with no matches", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", feature: "archive", archive: "empty" });
  await expect(page.getByRole("combobox", { name: "Ended" })).toHaveValue("30");
  await expect(page.getByText("No ended runs yet")).toBeVisible();
  await expect(page.getByText("A run moves here when it ends.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Clear filters" })).toHaveCount(0);
});

test("Archive filters the list and opens either run in a journey", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", production: true });
  const archive = page.getByRole("region", { name: "Archive", exact: true });
  const count = archive.getByText(/Showing .* ended runs/);
  const workstream = archive.getByRole("combobox", { name: "Workstream" });
  const team = archive.getByRole("combobox", { name: "Team" });
  const ended = archive.getByRole("combobox", { name: "Ended" });
  const done = archive.getByRole("button", { name: "Done", exact: true });
  await workstream.selectOption("development");
  await ended.selectOption("any");
  await expect(count).toHaveText("Showing 2 of 2 ended runs");
  await team.selectOption("plan-review");
  await expect(count).toHaveText("Showing 1 of 1 ended runs");
  await done.click();
  await expect(done).toHaveAttribute("aria-pressed", "true");
  await archive.getByRole("button", { name: "Failed", exact: true }).click();
  await done.click();
  await expect(count).toHaveText("Showing 0 of 0 ended runs");
  await archive.getByRole("button", { name: "Clear filters" }).click();
  await expect(workstream).toHaveValue("");
  await expect(team).toHaveValue("");
  await expect(ended).toHaveValue("30");
  await expect(count).toHaveText("Showing 4 of 4 ended runs");
  await archive.getByRole("button", { name: /^Build .* · Done$/ }).click();
  await expect(archive.getByRole("heading", { name: "Original intake", exact: true })).toBeVisible();
  await archive.getByRole("button", { name: /^Planning .* · Done$/ }).click();
  await expect(archive.getByRole("heading", { name: "Intake through Orca automations", exact: true })).toBeVisible();
});

test("Archive retries list, detail and pagination errors without losing loaded rows", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "orca", {
      configurable: true,
      set(frame: Window["orca"]) {
        const request = frame.plugin.request.bind(frame.plugin);
        const failures = new Set(["api.archiveRuns", "api.archiveDetail", "page"]);
        frame.plugin.request = (name, input, options) => {
          const key = name === "api.archiveRuns" && input && typeof input === "object" && "cursor" in input && input.cursor ? "page" : name;
          if (failures.delete(key)) return Promise.reject(new Error("Connection lost"));
          return request(name, input, options);
        };
        Object.defineProperty(window, "orca", { value: frame });
      },
    });
  });
  await openBoardPage(page, { tab: "archive", production: true, archive: "paged", params: { report: "error" } });
  const retry = (scope: string) => page.getByRole("alert").filter({ hasText: scope }).getByRole("button", { name: "Retry" });
  await retry("Could not load archive: Connection lost").click();
  await retry("Could not load run: Connection lost").click();
  await page.getByRole("button", { name: "Load more runs" }).click();
  await expect(page.getByText("Showing 50 of 52 ended runs")).toBeVisible();
  await retry("Could not load more runs: Connection lost").click();
  await expect(page.getByText("Showing 52 of 52 ended runs")).toBeVisible();
  await page.getByRole("button", { name: "Open full report", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Report unavailable.");
});

test("Open full report opens the report of the selected run", async ({ page }) => {
  await page.addInitScript(() => {
    const opened: unknown[] = [];
    Object.defineProperty(window, "orca", {
      configurable: true,
      set(frame: Window["orca"]) {
        const request = frame.plugin.request.bind(frame.plugin);
        frame.plugin.request = <T>(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<T> => {
          if (name === "api.openReport") opened.push(input);
          return request<T>(name, input, options);
        };
        Object.defineProperty(window, "orca", { value: frame });
      },
    });
    (window as unknown as { __openedReports: unknown[] }).__openedReports = opened;
  });
  await openBoardPage(page, { tab: "archive", production: true });
  await page.getByRole("button", { name: "Open full report", exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { __openedReports: unknown[] }).__openedReports)).toEqual([{ runId: "R41" }]);
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("Archive keeps readable detail when item, journey and events are unavailable", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "orca", {
      configurable: true,
      set(frame: Window["orca"]) {
        const request = frame.plugin.request.bind(frame.plugin);
        frame.plugin.request = async <T>(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<T> => {
          const result = await request<T>(name, input, options);
          if (name !== "api.archiveDetail" || !result) return result;
          return {
            ...result, hasBrief: false, journey: [], now: null, decisions: [], timeline: [],
            problems: ["item", "journey", "events"].map(part => ({ part, message: "Record unavailable" })),
          };
        };
        Object.defineProperty(window, "orca", { value: frame });
      },
    });
  });
  await openBoardPage(page, { tab: "archive", production: true });
  await expect(page.getByText("Could not load item: Record unavailable")).toBeVisible();
  await expect(page.getByText("Could not load journey: Record unavailable")).toBeVisible();
  await expect(page.getByText("This run had no brief.")).toBeVisible();
  for (const tab of ["Decisions and checks", "Timeline"]) {
    await page.getByRole("tab", { name: tab }).click();
    const panel = page.getByRole("tabpanel", { name: tab });
    await expect(panel.getByText("Could not load events: Record unavailable")).toBeVisible();
    await expect(panel.getByText(/^No .* recorded$/)).toHaveCount(0);
  }
});

const verdictAt = "2026-12-08T10:12:00Z";
const commandDecisions: ArchiveDetail["decisions"] = [
  { at: verdictAt, text: "Unit result file: fail (exit 0)", result: "fail", by: "result file" },
  { at: verdictAt, text: "Smoke result file: pass (exit 7)", result: "pass", by: "result file" },
  { at: verdictAt, text: "Deploy result file: unclear (exit 0)", result: "unclear", by: "result file" },
  { at: verdictAt, text: "Lint exited 0", result: "pass", by: "exit code" },
];

for (const theme of ["dark", "light"] as const) {
  test(`Archive attributes command verdicts to their actual source (${theme})`, async ({ page }, testInfo) => {
    await page.addInitScript(decisions => {
      Object.defineProperty(window, "orca", {
        configurable: true,
        set(frame: Window["orca"]) {
          const request = frame.plugin.request.bind(frame.plugin);
          frame.plugin.request = async <T>(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<T> => {
            const result = await request<T>(name, input, options);
            return name === "api.archiveDetail" && result ? { ...result, decisions } : result;
          };
          Object.defineProperty(window, "orca", { value: frame });
        },
      });
    }, commandDecisions);
    const errors = await openBoardPage(page, { tab: "archive", production: true, theme });
    await page.evaluate(() => window.__boardFixture.routeTo({ tab: "archive", run: "R41" }));
    const tab = page.getByRole("tab", { name: "Decisions and checks" });
    await tab.click();
    const panel = page.getByRole("tabpanel", { name: "Decisions and checks" });
    for (const width of [...BOARD_WIDTHS, 720]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(tab).toHaveAttribute("aria-selected", "true");
      for (const { text, result, by } of commandDecisions) {
        const row = panel.locator(".ba-entry").filter({ has: page.getByText(text, { exact: true }) });
        await expect(row.getByText(result, { exact: true })).toBeVisible();
        await expect(row.getByText(new RegExp(`^by ${by} · `))).toBeVisible();
      }
      await expect(panel.getByText("pass", { exact: true })).toHaveCount(2);
      await expectNoSideScroll(page);
      await panel.screenshot({ path: testInfo.outputPath(`archive-command-verdicts-${theme}-${width}.png`), animations: "disabled" });
    }
    expect(errors).toEqual([]);
  });
}

test("Archive formats the note and expands or collapses a long preview", async ({ page }) => {
  const note = "# Intake through Orca automations\n\n**Checks passed**\n\n"
    + Array.from({ length: 15 }, (_, i) => `- Check ${i + 1}`).join("\n");
  await page.addInitScript(text => {
    Object.defineProperty(window, "orca", {
      configurable: true,
      set(frame: Window["orca"]) {
        const request = frame.plugin.request.bind(frame.plugin);
        frame.plugin.request = async <T>(name: string, input?: unknown, options?: { timeoutMs?: number }): Promise<T> => {
          if (name === "api.archiveExport") return { filename: "R41.md", mime: "text/markdown", text } as T;
          const result = await request<T>(name, input, options);
          if (name !== "api.archiveDetail" || !result) return result;
          const detail = result as unknown as ArchiveDetail;
          return {
            ...detail, row: { ...detail.row, createdAt: "2026-12-07T18:00:00Z" }, closing: { ...detail.closing, text },
            criteria: [{ index: 0, text: "Use `automation`", verdict: { met: true, evidence: "**Verified**" } }],
            members: detail.members.map(member => ({ ...member, result: "_Merged_" })),
            tasks: detail.tasks.map(task => ({ ...task, title: "Route **intake**", result: "`done`" })),
            changes: [".conductor/factory.json"],
            timeline: [
              { at: "2026-12-07T18:00:00Z", text: "Created the run" },
              { at: "2026-12-08T10:12:00Z", text: "Closed the run" },
            ],
          } as T;
        };
        Object.defineProperty(window, "orca", { value: frame });
      },
    });
  }, note);
  await openBoardPage(page, { tab: "archive", production: true });
  const quote = page.locator("blockquote");
  await expect(quote.getByText("Intake through Orca automations", { exact: true })).toHaveCount(0);
  await expect(quote.locator("strong")).toHaveText("Checks passed");
  const showAll = quote.getByRole("button", { name: "Show all", exact: true });
  await expect(showAll).toBeVisible();
  const preview = quote.locator(".ba-note-preview");
  const collapsedHeight = (await preview.boundingBox())!.height;
  await showAll.click();
  const showLess = quote.getByRole("button", { name: "Show less" });
  await expect(showLess).toHaveAttribute("aria-expanded", "true");
  await expect(preview).toHaveCount(0);
  expect((await quote.locator(".ba-note").boundingBox())!.height).toBeGreaterThan(collapsedHeight);
  await showLess.click();
  await expect(showAll).toHaveAttribute("aria-expanded", "false");
  await expect(page.locator(".ba-criteria code")).toHaveText("automation");
  await expect(page.locator(".ba-criteria strong")).toHaveText("Verified");
  await expect(page.getByRole("tabpanel", { name: "Members" }).locator("em").first()).toHaveText("Merged");
  await page.getByRole("tab", { name: "Tasks" }).click();
  await expect(page.getByRole("tabpanel", { name: "Tasks" }).locator("b strong")).toHaveText("intake");
  await expect(page.getByRole("tabpanel", { name: "Tasks" }).locator("small code")).toHaveText("done");
  await page.getByRole("tab", { name: "Decisions and checks" }).click();
  await expect(page.getByRole("tabpanel", { name: "Decisions and checks" })).toContainText("Approve plan");
  await page.getByRole("tab", { name: "Changes" }).click();
  await expect(page.getByRole("tabpanel", { name: "Changes" }).getByRole("listitem")).toHaveText(".conductor/factory.json");
  await page.getByRole("tab", { name: "Timeline" }).click();
  const timeline = page.getByRole("tabpanel", { name: "Timeline" });
  await expect(timeline.getByRole("listitem")).toHaveText([/Created the run/, /Closed the run/]);
  await expect(timeline.locator("time")).toHaveText([/Dec 7/, /Dec 8/]);
  await page.getByRole("button", { name: "Export ▾" }).click();
  await page.getByRole("menuitem", { name: "Markdown summary" }).click();
  await expect(page.getByRole("textbox", { name: "Exported text" })).toHaveValue(note);
});

test("Archive list titles carry the full title as a tooltip", async ({ page }) => {
  await openBoardPage(page, { tab: "archive", feature: "archive" });
  const titles = page.locator(".ba-row-top b");
  await expect(titles.first()).toBeVisible();
  for (const title of await titles.all()) await expect(title).toHaveAttribute("title", (await title.textContent())!);
});
