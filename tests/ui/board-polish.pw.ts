import { expect, test, type Page } from "@playwright/test";
import { openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll, openSidebar } from "./harness";

test("Board Inbox waits for the dashboard across remount, decline and a fresh confirmation", async ({ page }) => {
  const sidebar = await page.context().newPage();
  let proposal: { token: string; command: Record<string, unknown> } | null = null;
  let answer: (approved: boolean) => void;
  await sidebar.exposeFunction("__readInboxReview", () => proposal && ({
    ...proposal, root: "/checkout/web", revision: "fixture", repository: "example/software", label: "factory",
    recovery: null, expiresAt: Date.parse("2026-12-08T17:01:00Z"),
  }));
  await sidebar.exposeFunction("__answerInboxReview", (input: { token: string; approve: boolean; projectId: string }) => {
    if (!proposal || input.token !== proposal.token || input.projectId !== proposal.command.projectId) throw new Error("Wrong review");
    proposal = null;
    answer(input.approve);
  });
  await page.exposeFunction("__requestInboxReview", async (command: Record<string, unknown>) => {
    const response = new Promise<boolean>((resolve) => { answer = resolve; });
    proposal = { command, token: crypto.randomUUID() };
    await sidebar.evaluate(() => (window as unknown as { __wakeInboxReview(): void }).__wakeInboxReview());
    return response;
  });
  await openSidebar(sidebar, { scenario: "shell-stubs", params: { review: "inbox" }, width: 400 });
  const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", scenario: "inbox-review", production: true });
  const inbox = page.getByRole("region", { name: "Inbox", exact: true });
  const title = inbox.getByRole("textbox", { name: "Title" });
  const add = inbox.getByRole("button", { name: "Add to factory" });
  const review = sidebar.getByRole("region", { name: "Review Inbox action" });
  await title.fill("Keep report preferences");
  await inbox.getByRole("textbox", { name: "Details" }).fill("Save the selected filter");
  await inbox.getByRole("switch", { name: "Also open a GitHub issue" }).click();
  await add.click();
  await expect(inbox.getByText(/Review this action in the Conductor sidebar/)).toBeVisible();
  await expect(review).toContainText("Keep report preferences");
  await sidebar.reload();
  await expect(review).toContainText("Save the selected filter");
  await expect(review).toContainText("example/software");
  await expect(review).toContainText("/checkout/web");
  await expectNoSideScroll(sidebar);
  await expectLook(sidebar, review, "inbox-dashboard-review.png");
  await expectLook(page, inbox, "board-inbox-awaiting-review.png");
  await review.getByRole("button", { name: "Decline" }).click();
  await expect(inbox.getByText(/Inbox action declined/)).toBeVisible();
  await expect(title).toHaveValue("Keep report preferences");
  await expect(inbox.getByText("Keep report preferences", { exact: true })).toHaveCount(0);
  await add.click();
  await review.getByRole("button", { name: "Confirm action" }).click();
  await expect(inbox.getByText("Keep report preferences", { exact: true })).toHaveCount(1);
  await expect(review).toHaveCount(0);
  await sidebar.close();
  expect(errors).toEqual([]);
});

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
  await inbox.getByRole("searchbox", { name: "Search open issues" }).fill("pin");
  await expect(inbox.getByText("Pin an agent per role")).toBeVisible();
  await expect(inbox.getByText("Keep report filters after a refresh")).toHaveCount(0);
  await expect(inbox.getByRole("checkbox", { name: /Pin an agent per role/ })).toBeVisible();
  await inbox.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(inbox.getByText("Export the run report as Markdown")).toBeVisible();
  expect(errors).toEqual([]);
});

test("Board Inbox queues a routed request with an issue, sends selected issues and sweeps", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", production: true });
  const inbox = page.getByRole("region", { name: "Inbox", exact: true });
  const add = inbox.getByRole("button", { name: /Add (request|to factory)/i });
  await expect(add).toBeDisabled();
  await inbox.getByRole("textbox", { name: "Title" }).fill("Improve the changelog");
  await inbox.getByRole("textbox", { name: "Details" }).fill("Include release links");
  await inbox.getByRole("combobox", { name: /Goes to/ }).selectOption({ label: "Development · Planning" });
  await inbox.getByRole("switch", { name: "Also open a GitHub issue" }).click();
  await add.click();
  await expect(inbox.getByText("Improve the changelog", { exact: true })).toBeVisible();
  await expect(inbox.getByRole("textbox", { name: "Title" })).toHaveValue("");
  await inbox.getByRole("checkbox", { name: /Keep report filters/ }).check();
  await inbox.getByRole("checkbox", { name: /Pin an agent/ }).check();
  await inbox.getByRole("button", { name: /Send .*to factory/i }).click();
  await expect(inbox.getByText("#48 · Labelled")).toBeVisible();
  await expect(inbox.getByText("#45 · Labelled")).toBeVisible();
  await page.reload();
  await inbox.getByRole("button", { name: "Acknowledge results" }).click();
  await expect(inbox.getByText("Send results")).toHaveCount(0);
  await inbox.getByRole("button", { name: /Run sweep now/i }).click();
  await expect(inbox.getByText("No requests waiting for the next sweep.")).toBeVisible();
  expect(errors).toEqual([]);
});

test("Board Inbox resumes the recorded request and resets issue publication after reload", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", scenario: "inbox-resume", production: true });
  const inbox = page.getByRole("region", { name: "Inbox", exact: true });
  await expect(inbox.getByRole("textbox", { name: "Title" })).toHaveValue("Improve filtering");
  await expect(inbox.getByRole("button", { name: "Add to factory" })).toBeDisabled();
  await inbox.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(inbox.getByText("Request added.")).toBeVisible();
  await page.reload();
  await expect(inbox.getByText("Improve filtering", { exact: true })).toHaveCount(1);
  await expect(inbox.getByRole("switch", { name: "Also open a GitHub issue" })).not.toBeChecked();
  await expect(inbox.getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Board Inbox releases an unrecorded draft and sets aside uncertain labels without retrying", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", scenario: "inbox-recovery", production: true });
  const inbox = page.getByRole("region", { name: "Inbox", exact: true });
  const title = inbox.getByRole("textbox", { name: "Title" });
  await expect(title).toHaveValue("Recover my draft");
  await expect(title).not.toBeEditable();
  await expect(inbox.getByText("Unresolved: #48")).toBeVisible();
  await expect(inbox.getByText("Pin an agent per role")).toBeVisible();
  await expectLook(page, inbox, "board-inbox-recovery.png");
  await expect(inbox.getByRole("button", { name: "Acknowledge results" })).toBeDisabled();
  await inbox.getByRole("button", { name: "Return to draft" }).click();
  await expect(title).toBeEditable();
  await expect(title).toHaveValue("Recover my draft");
  await title.fill("Corrected draft");
  await inbox.getByRole("button", { name: "Add to factory" }).click();
  await expect(inbox.getByText("Corrected draft", { exact: true })).toBeVisible();
  await inbox.getByRole("button", { name: "Set batch aside" }).click();
  await expect(inbox.getByText("Send results")).toHaveCount(0);
  await page.reload();
  await inbox.getByRole("checkbox", { name: /Pin an agent/ }).check();
  await inbox.getByRole("button", { name: "Send 1 to factory" }).click();
  await expect(inbox.getByText("#45 · Labelled")).toBeVisible();
  await expect(inbox.getByRole("checkbox", { name: /Keep report filters/ })).not.toBeChecked();
  await expect(inbox.getByText("#48 · Labelled")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Board Inbox never offers project writes in All projects", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", production: true });
  const inbox = page.getByRole("region", { name: "Inbox", exact: true });
  await expect(inbox.getByRole("textbox", { name: "Title" })).toBeVisible();
  await page.getByRole("tab", { name: "All projects", exact: true }).click();
  await expect(inbox.getByRole("textbox", { name: "Title" })).toHaveCount(0);
  await expect(inbox.getByRole("button", { name: /send .*to factory|run sweep now|add request/i })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("Board Inbox opens the configured repository and keeps a copy fallback on cancellation", async ({ page }) => {
  const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", production: true });
  const button = page.getByRole("button", { name: "Open on GitHub" });
  await button.click();
  await expect(page.getByRole("status").filter({ hasText: "GitHub didn’t open" })).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { __openedGithub?: string }).__openedGithub))
    .toBe("https://github.com/example/software/issues?q=is%3Aissue");
  await expect(page.getByRole("button", { name: "Copy GitHub link" })).toBeEnabled();
  expect(errors).toEqual([]);
});

for (const decision of ["dismiss", "close"]) {
  test(`Board Inbox duplicate review: ${decision}`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", production: true, scenario: "inbox-duplicate" });
    const row = page.getByText("Keep report filters after a refresh", { exact: true });
    const close = page.getByRole("button", { name: "Close as duplicate", exact: true });
    await expect(page.getByText(/Possible duplicate of #44: .*88% match/)).toBeVisible();
    await page.getByRole("checkbox", { name: /Keep report filters/ }).check();
    await close.click();
    const confirm = page.getByRole("button", { name: "Close issue #48 as duplicate" });
    await expect(confirm).toBeVisible();
    if (decision === "close") await expectLook(page, page.locator(".fb-shell"), "board-inbox-duplicate.png");
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(row).toBeVisible();
    await expect(close).toBeVisible();
    if (decision === "close") {
      await close.click();
      await confirm.click();
    } else {
      await page.getByRole("button", { name: "Not a duplicate" }).click();
    }
    await expect(page.getByText(/Possible duplicate of #44/)).toHaveCount(0);
    await expect(page.getByRole("button", { name: decision === "close" ? "Send 0 to factory" : "Send 1 to factory" })).toBeVisible();
    await page.reload();
    await expect(page.getByText("Pin an agent per role")).toBeVisible();
    await expect(row).toHaveCount(decision === "close" ? 0 : 1);
    await expect(close).toHaveCount(0);
    expect(errors).toEqual([]);
  });
}

test("Board Inbox shows a selectable GitHub URL if clipboard access is refused", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: {
      writeText: async () => { throw new DOMException("Clipboard access denied", "NotAllowedError"); },
    } });
  });
  const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", production: true });
  const inbox = page.getByRole("region", { name: "Inbox", exact: true });
  const url = inbox.getByText("https://github.com/example/software/issues?q=is%3Aissue", { exact: true });
  await expect(url).toBeHidden();
  await inbox.getByRole("button", { name: "Copy GitHub link" }).click();
  await expect(url).toBeVisible();
  expect(errors).toEqual([]);
});

test("Board Refresh replaces an unresponsive Inbox issue read", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "orca", {
      configurable: true,
      set(frame: Window["orca"]) {
        const request = frame.plugin.request.bind(frame.plugin);
        let held = false;
        frame.plugin.request = (name, input, options) => {
          if (name === "api.intakeIssues" && !held) {
            held = true;
            return new Promise(() => {});
          }
          return request(name, input, options);
        };
        Object.defineProperty(window, "orca", { value: frame });
      },
    });
  });
  const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox" });
  const inbox = page.getByRole("region", { name: "Inbox", exact: true });
  await expect(inbox.getByRole("status").filter({ hasText: /loading/i })).toBeVisible();
  await page.locator(".fb-header").getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(inbox.getByText("Keep report filters after a refresh")).toBeVisible({ timeout: 2_000 });
  expect(errors).toEqual([]);
});

for (const [width, theme] of [[1400, "dark"], [800, "light"]] as const) {
  test(`Board Inbox presents the queue and issue browser at ${width}px ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { tab: "inbox", feature: "inbox", width, theme });
    const inbox = page.getByRole("region", { name: "Inbox", exact: true });
    await expect(inbox.getByText("Export the run report as Markdown")).toBeVisible();
    await expect(inbox.getByText("Keep report filters after a refresh")).toBeVisible();
    await expect(inbox.getByText("enhancement", { exact: true })).toBeVisible();
    await expect(inbox.getByRole("switch", { name: "Also open a GitHub issue" })).toBeEnabled();
    await expect(inbox.getByRole("button", { name: /Run sweep now/i })).toBeEnabled();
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
    await expect(settings.getByRole("button", { name: "Open factory.json" })).toHaveClass(/btn/);
    await expectLook(page, settings, `board-polish-settings-${theme}-${width}.png`);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}
