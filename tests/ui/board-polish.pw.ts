import { expect, test, type Page } from "@playwright/test";
import { openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

test("Board Inbox can browse GitHub while the queue is locked", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", scenario: "refresh-held" });
  const inbox = page.getByRole("region", { name: "Inbox", exact: true });
  await expect(inbox.getByText("The intake queue is locked. If Retry doesn’t help, see the Conductor README for lock recovery.")).toBeVisible();
  await expect(inbox.getByText("Keep report filters after a refresh")).toBeVisible();
  await expect(inbox.getByText("/private/example", { exact: false })).toHaveCount(0);
  await inbox.getByRole("button", { name: "In factory (1)", exact: true }).click();
  await expect(inbox.getByText("Handle spaces in the Windows launcher")).toBeVisible();
  await expect(inbox.getByText("In factory · next sweep")).toBeVisible();
  await inbox.getByRole("button", { name: "All open (3)", exact: true }).click();
  await inbox.getByRole("textbox", { name: "Search open issues" }).fill("pin");
  await expect(inbox.getByText("Pin an agent per role")).toBeVisible();
  await expect(inbox.getByText("Keep report filters after a refresh")).toHaveCount(0);
  await expect(inbox.getByRole("checkbox")).toHaveCount(0);
  await expect(inbox.getByRole("button", { name: /send to factory|run sweep now|add request/i })).toHaveCount(0);
  await inbox.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(inbox.getByText("Export the run report as Markdown")).toBeVisible();
  expect(errors).toEqual([]);
});

for (const [width, theme] of [[1400, "dark"], [800, "light"]] as const) {
  test(`Board Inbox presents the queue and issue browser at ${width}px ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", width, theme });
    const inbox = page.getByRole("region", { name: "Inbox", exact: true });
    await expect(inbox.getByText("Export the run report as Markdown")).toBeVisible();
    await expect(inbox.getByText("Keep report filters after a refresh")).toBeVisible();
    await expect(inbox.getByText("enhancement", { exact: true })).toBeVisible();
    await expect(inbox.getByText('orca-conductor intake add "<title>" --project "<id-or-path>"', { exact: true })).toBeVisible();
    await expect(inbox.getByText(/use Inbox in the Conductor sidebar/i)).toHaveCount(0);
    await expectLook(page, inbox, `board-polish-inbox-${theme}-${width}.png`);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}

// Look checks for the Board tabs restyled with kit controls (Archive, Settings). Archive has no fixture scenario of
// its own, so these tests answer api.archiveRuns and api.archiveDetail with fixed rows, like the other archive tests.
async function archiveData(page: Page) {
  await page.addInitScript(() => {
    let bridge: { plugin: { request: (name: string, input: { runId?: string; cursor?: string }) => Promise<unknown> } };
    Object.defineProperty(window, "orca", {
      configurable: true,
      get: () => bridge,
      set: (value) => {
        bridge = value;
        const request = value.plugin.request.bind(value.plugin);
        const development = { id: "development", name: "Development" };
        const support = { id: "support", name: "Support" };
        const rows = [
          { id: "R41", title: "Plan review", itemTitle: "Intake through Orca automations", itemId: "W41", itemLabel: "#41", itemRuns: 2, createdAt: "2026-12-08T09:00:00Z", endedAt: "2026-12-08T10:12:00Z", outcome: "done", team: "plan-review", workstream: development, stage: "Planning", mode: "team", round: 2, rounds: 2, tasks: { total: 4, done: 4 } },
          { id: "R38", title: "Fix sidebar", itemTitle: "Sidebar navigation loses the selected tab after refresh", itemId: "W38", itemLabel: "#38", itemRuns: 1, createdAt: "2026-12-07T13:00:00Z", endedAt: "2026-12-07T13:44:00Z", outcome: "partial", team: "bug-fix", workstream: support, stage: "Fix", mode: "team", round: 1, rounds: 2, tasks: { total: 5, done: 3 } },
          { id: "R35", title: "QA live", itemTitle: "Reviewer effort not passed to the OMP agent", itemId: "W35", itemLabel: "#35", itemRuns: 1, createdAt: "2026-12-06T08:00:00Z", endedAt: "2026-12-06T09:30:00Z", outcome: "failed", team: "qa-live", workstream: support, stage: "QA", mode: "delegation", tasks: { total: 2, done: 1 } },
          { id: "R30", title: "One-off cleanup", itemTitle: "", itemId: null, itemLabel: "", createdAt: "2026-12-05T08:00:00Z", endedAt: "2026-12-05T08:20:00Z", outcome: "cancelled", team: "build", tasks: { total: 0, done: 0 } },
        ];
        const facets = { none: 1, workstreams: [{ id: "development", name: "Development", count: 1 }, { id: "support", name: "Support", count: 2 }], teams: [{ title: "plan-review", count: 1 }, { title: "bug-fix", count: 1 }], unknown: 0 };
        value.plugin.request = async (name: string, input: { runId?: string; cursor?: string }) => {
          if (name === "api.archiveRuns") return input.cursor ? { rows: [], total: 4, nextCursor: null, facets } : { rows, total: 4, nextCursor: "c1", facets };
          if (name === "api.archiveDetail") return {
            row: rows.find((row) => row.id === input.runId) ?? rows[0], lead: { agent: "claude-code", model: "opus" },
            closing: { text: "All four tasks merged; the intake sweep now runs from an Orca automation every 5 minutes.", source: "lead" }, hasBrief: true,
            criteria: [{ index: 0, text: "Sweep runs on a schedule", verdict: { met: true, evidence: "automation log" } }, { index: 1, text: "Paused factory skips the sweep", verdict: { met: null, evidence: null } }, { index: 2, text: "Errors reach the Inbox", verdict: { met: false, evidence: "no banner yet" } }],
            journey: [rows[0], { ...rows[0], id: "R40", stage: "Build" }], now: { kind: "live", stage: "Build", runId: "live" },
            members: [{ role: "api", agent: "codex", model: "gpt-5", state: "done", result: "merged" }, { role: "tester", agent: "claude-code", model: "sonnet", state: "done", result: "passed" }],
            tasks: [], decisions: [], changes: [], timeline: [], problems: [], followUp: { ok: true }, reopen: { ok: false, reason: "item-live" },
          };
          return request(name, input);
        };
      },
    });
  });
}

for (const [width, theme] of [[1400, "dark"], [1400, "light"], [800, "dark"]] as const) {
  test(`Archive uses kit controls at ${width}px ${theme}`, async ({ page }) => {
    await archiveData(page);
    const errors = await openBoardPage(page, { tab: "archive", feature: "archive", width, theme });
    const archive = page.getByRole("region", { name: "Archive", exact: true });
    await expect(archive.getByText("Showing 4 of 4 ended runs")).toBeVisible();
    await expect(archive.getByRole("button", { name: "Done", exact: true })).toHaveClass(/chip/);
    if (width === 1400) await expect(archive.getByRole("heading", { name: "Intake through Orca automations", level: 2 })).toBeVisible();
    await expectLook(page, archive, `board-polish-archive-${theme}-${width}.png`);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}

for (const [width, theme] of [[1400, "dark"], [1400, "light"], [800, "dark"]] as const) {
  test(`Settings uses the section nav and panel at ${width}px ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "settings", feature: "settings", scenario: "settings", width, theme });
    const settings = page.getByRole("region", { name: "Settings", exact: true });
    await expect(settings.getByRole("heading", { name: "Automations", exact: true })).toBeVisible();
    await expect(settings.getByRole("row").filter({ hasText: "Intake sweep" })).toContainText("Installed");
    await expect(settings.getByRole("row").filter({ hasText: "Stage hand-off" })).toContainText("4 min ago");
    await expect(settings.getByRole("button", { name: "Open factory.json" })).toHaveClass(/btn/);
    await expectLook(page, settings, `board-polish-settings-${theme}-${width}.png`);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}
