import { expect, test, type Page } from "@playwright/test";
import { expectNoSideScroll, openSidebar, setFocus, SIDEBAR_WIDTHS } from "./harness";

type InboxCall = { name: string; input: Record<string, unknown> };
interface InboxHarness {
  __inboxRequests: InboxCall[];
  __releaseInbox(): void;
  __resolveInboxSend(): void;
  __setInboxFault(fault: string): void;
  __setFocus(value: "main"): void;
  __inboxBoundary(): Promise<boolean[]>;
}
const calls = (page: Page) => page.evaluate(() => {
  const harness = window as unknown as InboxHarness;
  return harness.__inboxRequests;
});
const writes = async (page: Page) => (await calls(page)).filter(({ name }) => ["api.intakeAdd", "api.intakeResume", "api.intakeSend", "api.intakeSweep"].includes(name));
const focusMain = (page: Page) => page.evaluate(() => (window as unknown as InboxHarness).__setFocus("main"));
const addCard = (page: Page) => page.getByRole("region", { name: "Add a request" });
const addButton = (page: Page) => addCard(page).getByRole("button", { name: "Add request", exact: true });
const issueSwitch = (page: Page) => addCard(page).getByRole("switch", { name: "Also open a GitHub issue" });

async function openInbox(page: Page, scenario = "board", width = 480) {
  await openSidebar(page, { tab: "Inbox", scenario: "shell-stubs", params: { inbox: scenario }, width });
  await expect(addCard(page)).toBeVisible();
}

async function fillAdd(page: Page, title = "  Export report  ") {
  await addCard(page).getByRole("textbox", { name: "Title" }).fill(title);
  await addCard(page).getByRole("textbox", { name: "Details" }).fill("Markdown body");
  await addCard(page).getByRole("tab", { name: "Chore" }).click();
}

test("Add validates inputs, sends the exact stage and remembers explicit issue opt-in", async ({ page }) => {
  await openInbox(page);
  expect(await writes(page)).toEqual([]);
  await expect(issueSwitch(page)).not.toBeChecked();
  await expect(addButton(page)).toBeDisabled();
  await fillAdd(page, "x".repeat(201));
  await expect(addCard(page)).toContainText("201 / 200");
  await expect(addButton(page)).toBeDisabled();
  await fillAdd(page);
  const detail = addCard(page).getByRole("textbox", { name: "Details" });
  await detail.fill("x".repeat(10_001));
  await expect(addButton(page)).toBeDisabled();
  await detail.fill("Markdown body");
  const route = addCard(page).getByRole("combobox", { name: "Goes to" });
  await expect(route.locator("option")).toHaveText(["Auto", "Development › Planning", "Support › Triage"]);
  await route.selectOption({ label: "Support › Triage" });
  await issueSwitch(page).click();
  await expect(addCard(page)).toContainText("Title and details go to acme/web");
  await page.getByRole("tab", { name: /^Runs/ }).click();
  await page.getByRole("tab", { name: /^Inbox/ }).click();
  await expect(issueSwitch(page)).toBeChecked();
  await expect(addCard(page).getByRole("textbox", { name: "Title" })).toHaveValue("  Export report  ");
  await addButton(page).click();
  await expect(addCard(page)).toContainText("Request added.");
  await expect(issueSwitch(page)).toBeChecked();
  await expect(addCard(page).getByRole("textbox", { name: "Title" })).toHaveValue("");
  expect(await writes(page)).toEqual([{ name: "api.intakeAdd", input: { projectId: "project", attemptId: expect.any(String),
    title: "Export report", details: "Markdown body", kind: "chore", goesTo: { workstream: "support", block: "triage" }, openIssue: true } }]);
});

test("Add keeps its draft while the write is pending, then confirms only the captured project", async ({ page }) => {
  await openInbox(page, "add-pending");
  await fillAdd(page);
  await addButton(page).click();
  await expect(addCard(page)).toContainText("Adding request…");
  await expect(addCard(page).getByRole("textbox", { name: "Title" })).toHaveValue("  Export report  ");
  await setFocus(page, "other");
  await expect(addCard(page).getByRole("textbox", { name: "Title" })).toHaveValue("");
  await page.evaluate(() => { const harness = window as unknown as InboxHarness; harness.__releaseInbox(); });
  await expect(addCard(page)).not.toContainText("Request added.");
  await focusMain(page);
  await expect(addCard(page)).toContainText("Request added.");
  expect((await writes(page))[0].input).toMatchObject({ projectId: "project", goesTo: null, openIssue: false });
});

for (const [scenario, copy] of [
  ["add-not-seen", "has not recorded this request"], ["add-lookup-error", "Lookup did not answer"],
] as const) test(`${scenario}: keeps the draft and reads the same attempt without another write`, async ({ page }) => {
  await openInbox(page, scenario);
  await fillAdd(page);
  await addButton(page).click();
  await expect(addCard(page)).toContainText(copy);
  await expect(addCard(page)).toContainText("Add reply was lost");
  await expect(addCard(page).getByRole("textbox", { name: "Title" })).toHaveValue("  Export report  ");
  await addCard(page).getByRole("button", { name: "Check status" }).click();
  await expect.poll(async () => (await calls(page)).filter(({ name }) => name === "api.intakeAddOutcome").length).toBe(2);
  expect(await writes(page)).toHaveLength(1);
  await expect(addButton(page)).toBeDisabled();
});

test("Add recovery reads a committed attempt or resumes the incomplete request exactly once", async ({ page }) => {
  await openInbox(page, "add-incomplete");
  await fillAdd(page);
  await addButton(page).click();
  await expect(addCard(page)).toContainText("The original request is incomplete");
  await addCard(page).getByRole("button", { name: "Resume", exact: true }).click();
  await expect(addCard(page)).toContainText("Request added.");
  expect((await writes(page)).at(-1)).toEqual({ name: "api.intakeResume", input: { projectId: "project", requestId: "I00000001" } });
  await openInbox(page, "add-committed");
  await fillAdd(page);
  await addButton(page).click();
  await expect(addCard(page)).toContainText("Request added.");
  expect(await writes(page)).toHaveLength(1);
});

test("Checking an Add abandoned through the CLI releases recovery without creating another issue", async ({ page }) => {
  await openInbox(page, "add-abandoned");
  await fillAdd(page);
  await issueSwitch(page).click();
  await addButton(page).click();
  await expect(addCard(page)).toContainText("The original request is incomplete");
  await addCard(page).getByRole("button", { name: "Check status" }).click();
  await expect(addCard(page).getByRole("button", { name: "Resume", exact: true })).toHaveCount(0);
  await expect(addCard(page).getByRole("textbox", { name: "Title" })).toHaveValue("");
  await expect(issueSwitch(page)).not.toBeChecked();
  await fillAdd(page);
  await expect(addButton(page)).toBeEnabled();
  expect(await writes(page)).toHaveLength(1);
});

test("Add keeps opted-in fields on destination drift and permits explicit manual-only opt-out", async ({ page }) => {
  await openInbox(page, "add-drift");
  await fillAdd(page);
  await issueSwitch(page).click();
  await addButton(page).click();
  await expect(addCard(page)).toContainText("The GitHub target changed");
  await expect(issueSwitch(page)).toBeChecked();
  expect(await writes(page)).toEqual([]);
  await issueSwitch(page).click();
  await expect(issueSwitch(page)).not.toBeChecked();
  await addButton(page).click();
  await expect(addCard(page)).toContainText("Request added.");
  expect((await writes(page))[0].input.openIssue).toBe(false);
});

for (const [scenario, copy] of [
  ["add-storage", "Inbox recovery storage is unavailable or invalid."], ["manual-off", "Manual intake is off for this project."],
] as const) test(`${scenario}: Add is blocked without dropping input`, async ({ page }) => {
  await openInbox(page, scenario);
  await fillAdd(page);
  await expect(addCard(page)).toContainText(copy);
  await expect(addButton(page)).toBeDisabled();
  expect(await writes(page)).toEqual([]);
});

for (const scenario of ["github-off", "github-unknown"]) test(`${scenario}: manual-only Add is independent`, async ({ page }) => {
  await openInbox(page, scenario);
  await fillAdd(page);
  await expect(issueSwitch(page)).toBeDisabled();
  await addButton(page).click();
  await expect(addCard(page)).toContainText("Request added.");
  expect((await writes(page))[0].input.openIssue).toBe(false);
});

const importCard = (page: Page) => page.getByRole("region", { name: "Import GitHub issues" });
const issueSearch = (page: Page) => importCard(page).getByRole("textbox", { name: "Search open issues" });
const sendButton = (page: Page) => importCard(page).getByRole("button", { name: "Send to factory", exact: true });
const issueReads = async (page: Page) => (await calls(page)).filter(({ name }) => name === "api.intakeIssues");
const releaseInbox = (page: Page) => page.evaluate(() => (window as unknown as InboxHarness).__releaseInbox());
const setInboxFault = (page: Page, fault: string) => page.evaluate((value) => (window as unknown as InboxHarness).__setInboxFault(value), fault);

test("Import discovers once per typing burst and does not publish an older query", async ({ page }) => {
  await openInbox(page, "import-query");
  const card = importCard(page);
  await expect(card.getByRole("checkbox", { name: /Dark mode toggle/ })).toBeVisible();
  const search = issueSearch(page);
  const queries = async () => (await issueReads(page)).map(({ input }) => input.search).filter(Boolean);
  await search.fill("dark");
  await expect.poll(queries).toEqual(["dark"]);
  await search.clear();
  await search.pressSequentially("markdown");
  await releaseInbox(page);
  await expect.poll(queries).toEqual(["dark", "markdown"]);
  await expect(card.getByRole("button", { name: "Not in factory (3)" })).toBeVisible();
  await expect(card.getByRole("checkbox", { name: /Dark mode toggle/ })).toHaveCount(0);
  await releaseInbox(page);
  await expect(card.getByRole("checkbox", { name: /Export reports as Markdown/ })).toBeVisible();
});

test("Import throttles passive discovery for 60 seconds on success and five minutes on failure", async ({ page }) => {
  await openInbox(page);
  const card = importCard(page);
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  const issue = card.getByRole("checkbox", { name: /Dark mode toggle/ });
  await expect(issue).toBeVisible();
  const initialReads = (await issueReads(page)).length;
  const at = (seconds: number) => page.clock.setFixedTime(new Date(Date.UTC(2026, 11, 8, 17) + seconds * 1000));
  await at(59);
  await refresh.click();
  expect(await issueReads(page)).toHaveLength(initialReads);

  await setInboxFault(page, "issues");
  await at(60);
  await refresh.click();
  await expect(card.getByRole("alert")).toContainText("Issue discovery did not answer.");
  await expect(issue).toBeVisible();
  expect(await issueReads(page)).toHaveLength(initialReads + 1);
  await at(359);
  await refresh.click();
  await expect(card.getByRole("alert")).toContainText("Issue discovery did not answer.");
  expect(await issueReads(page)).toHaveLength(initialReads + 1);
  await at(360);
  await refresh.click();
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(await issueReads(page)).toHaveLength(initialReads + 2);

  await setInboxFault(page, "issues");
  await at(420);
  await refresh.click();
  await expect(card.getByRole("alert")).toContainText("Issue discovery did not answer.");
  await card.getByRole("button", { name: "Retry" }).click();
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(await issueReads(page)).toHaveLength(initialReads + 4);
});

test("Import shows worker counts, preserves selections across queries and never selects in-factory rows", async ({ page }) => {
  await openInbox(page);
  const card = importCard(page);
  await expect(card.getByRole("combobox", { name: "Repository" })).toBeDisabled();
  await expect(card.getByRole("button", { name: "Not in factory (3)" })).toHaveAttribute("aria-pressed", "true");
  await card.getByRole("checkbox", { name: /Dark mode toggle/ }).check();
  await issueSearch(page).fill("markdown");
  await expect(card.getByRole("checkbox", { name: /Export reports as Markdown/ })).toBeVisible();
  await expect(card.getByRole("checkbox", { name: /Dark mode toggle/ })).toHaveCount(0);
  await expect(card).toContainText("1 selected");
  await card.getByRole("checkbox", { name: /Export reports as Markdown/ }).check();
  await issueSearch(page).fill("no matching issue");
  await expect(card).toContainText("No issues match this search.");
  await expect(card).not.toContainText("Showing");
  await issueSearch(page).clear();
  await card.getByRole("button", { name: "In factory (2)", exact: true }).click();
  await expect(card.getByText("In factory · Triage")).toBeVisible();
  await expect(card.getByText("In factory · next sweep")).toBeVisible();
  await expect(card.getByRole("checkbox")).toHaveCount(0);
  await card.getByRole("button", { name: "All open (5)" }).click();
  await expect(card.getByRole("checkbox", { name: /Dark mode toggle/ })).toBeChecked();
  await expect(card.getByRole("checkbox", { name: /Export reports as Markdown/ })).toBeChecked();
  await sendButton(page).click();
  await expect(card).toContainText("#163 · Labelled");
  await expect(card).toContainText("#168 · Labelled");
  expect((await writes(page))[0].input).toMatchObject({ projectId: "project", numbers: [163, 168], sendId: expect.any(String) });
});

test("Import distinguishes empty filters, capped discovery and no search matches", async ({ page }) => {
  await openInbox(page, "empty");
  const card = importCard(page);
  await expect(card).toContainText("No open issues outside the factory.");
  await card.getByRole("button", { name: "In factory (0)", exact: true }).click();
  await expect(card).toContainText("No open issues in the factory.");
  await card.getByRole("button", { name: "All open (0)" }).click();
  await expect(card).toContainText("No open issues in this repository.");
  await openInbox(page, "import-cap");
  await expect(card).toContainText("Showing 50 of 101 open issues for this filter.");
  await issueSearch(page).fill("fixture issue");
  await expect(card.getByRole("checkbox")).toHaveCount(50);
  await expect(card).not.toContainText("Showing");
});

test("Import keeps source and destination read failures distinct", async ({ page }) => {
  for (const [scenario, copy] of [
    ["github-off", "GitHub intake is off"], ["github-missing", "No GitHub repository is configured"],
    ["github-error", "GitHub discovery did not answer"], ["import-loading", "Loading Inbox…"],
  ]) {
    await openInbox(page, scenario);
    await expect(importCard(page)).toContainText(copy);
    await expect(sendButton(page)).toBeDisabled();
  }
  await openInbox(page, "import-drift");
  await importCard(page).getByRole("checkbox", { name: /Dark mode toggle/ }).check();
  await sendButton(page).click();
  await expect(importCard(page)).toContainText("The GitHub target changed");
  expect(await writes(page)).toEqual([]);
});

test("Import reports in-progress and distinct per-number terminal outcomes", async ({ page }) => {
  await openInbox(page, "import-partial");
  for (const row of await importCard(page).getByRole("checkbox").all()) await row.check();
  await sendButton(page).click();
  await expect(importCard(page)).toContainText("Sending issues…");
  await page.evaluate(() => { const harness = window as unknown as InboxHarness; harness.__releaseInbox(); });
  for (const result of ["#163 · Already in factory", "#168 · Not open", "#170 · Not found"]) await expect(importCard(page)).toContainText(result);
});

test("Import reconciles a fulfilled error as uncertain until the worker supplies terminal evidence", async ({ page }) => {
  await openInbox(page, "import-uncertain");
  await importCard(page).getByRole("checkbox", { name: /Dark mode toggle/ }).check();
  await sendButton(page).click();
  await expect(importCard(page)).toContainText("Unresolved: #163");
  await expect(importCard(page).getByRole("button", { name: "Acknowledge results" })).toBeDisabled();
  await importCard(page).getByRole("button", { name: "Check status" }).click();
  await expect(importCard(page)).toContainText("Unresolved: #163");
  expect(await writes(page)).toHaveLength(1);
  await page.evaluate(() => { const harness = window as unknown as InboxHarness; harness.__resolveInboxSend(); });
  await importCard(page).getByRole("button", { name: "Check status" }).click();
  await expect(importCard(page)).toContainText("#163 · Labelled");
});

async function loseMiddle(page: Page) {
  await openInbox(page, "import-lost-middle");
  const card = importCard(page);
  for (const prefix of ["a-group", "b-group", "c-group"]) {
    await issueSearch(page).fill(prefix);
    await expect(card.getByRole("checkbox", { name: new RegExp(prefix) })).toHaveCount(prefix === "c-group" ? 1 : 50);
    for (const row of await card.getByRole("checkbox").all()) await row.check();
  }
  await expect(card).toContainText("101 selected");
  await sendButton(page).click();
  await expect(card).toContainText("The middle reply was lost");
  expect((await writes(page)).map(({ input }) => (input.numbers as number[]).length)).toEqual([50, 50]);
}

async function reloadInbox(page: Page) {
  await page.reload();
  await page.getByRole("tab", { name: /^Inbox/ }).click();
  await expect(importCard(page)).toBeVisible();
}

test("Import reload preserves confirmed, unresolved and unsent groups until explicit acknowledgement", async ({ page }) => {
  await loseMiddle(page);
  const card = importCard(page);
  await reloadInbox(page);
  await expect(card).toContainText("#1 · Labelled");
  await expect(card).toContainText("Unresolved: #51");
  await expect(card).toContainText("Not dispatched: #101");
  await expect(sendButton(page)).toBeDisabled();
  expect(await writes(page)).toEqual([]);
  await page.evaluate(() => { const harness = window as unknown as InboxHarness; harness.__resolveInboxSend(); });
  await reloadInbox(page);
  await expect(card).toContainText("#51 · Error: label refused");
  await expect(card).toContainText("Not dispatched: #101");
  await card.getByRole("button", { name: "Acknowledge results" }).click();
  await expect(card.getByRole("button", { name: "Retry eligible failures" })).toBeEnabled();
  await expect(card.getByRole("button", { name: "Send remaining issues" })).toBeEnabled();
  expect(await writes(page)).toEqual([]);
  await reloadInbox(page);
  await expect(card.getByRole("button", { name: "Retry eligible failures" })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Send remaining issues" })).toHaveCount(0);
  expect(await writes(page)).toEqual([]);
});

test("Import sends acknowledged retry groups only in separate explicit fresh batches", async ({ page }) => {
  await loseMiddle(page);
  const original = (await writes(page)).map(({ input }) => input.sendId);
  const card = importCard(page);
  await page.evaluate(() => { const harness = window as unknown as InboxHarness; harness.__resolveInboxSend(); });
  await card.getByRole("button", { name: "Check status" }).click();
  await card.getByRole("button", { name: "Acknowledge results" }).click();
  await card.getByRole("button", { name: "Retry eligible failures" }).click();
  await expect(card).toContainText("#51 · Labelled");
  await card.getByRole("button", { name: "Acknowledge results" }).click();
  await card.getByRole("button", { name: "Send remaining issues" }).click();
  await expect(card).toContainText("#101 · Labelled");
  const later = (await writes(page)).slice(2);
  expect(later.map(({ input }) => input.numbers)).toEqual([[51], [101]]);
  expect(new Set([...original, ...later.map(({ input }) => input.sendId)]).size).toBe(4);
});

test("Import keeps existing eligible failures when the never-dispatched tail fails", async ({ page }) => {
  await loseMiddle(page);
  const card = importCard(page);
  const acknowledge = card.getByRole("button", { name: "Acknowledge results" });
  await page.evaluate(() => (window as unknown as InboxHarness).__resolveInboxSend());
  await card.getByRole("button", { name: "Check status" }).click();
  await acknowledge.click();
  await setInboxFault(page, "send-tail");
  await card.getByRole("button", { name: "Send remaining issues" }).click();
  await expect(card).toContainText("#101 · Error: tail label refused");
  await acknowledge.click();
  await card.getByRole("button", { name: "Retry eligible failures" }).click();
  await expect(card).toContainText("#101 · Labelled");
  expect((await writes(page)).slice(2).map(({ input }) => input.numbers)).toEqual([[101], [51, 101]]);
});

const waiting = (page: Page) => page.getByRole("region", { name: "Waiting for the next sweep" });
const sweepButton = (page: Page) => waiting(page).getByRole("button", { name: "Sweep now", exact: true });

for (const width of SIDEBAR_WIDTHS) {
  for (const [scenario, copy] of [
    ["board", "Sweep estimate: in 4 min · every 5 min"],
    ["paused", "The factory is paused, so the sweep waits."],
    ["intake-off", "Intake is off for this project, so there is nothing to sweep."],
    ["github-error", "GitHub discovery failed"],
    ["empty", "No requests waiting for the next sweep."],
    ["blocked", "Needs a look"],
    ["unlisted", "The sweep has 2 more requests not listed here."],
    ["unknown", "Sweep timing is unavailable."],
    ["long", "Age unknown"],
    ["no-last", "No sweep has run yet · every 5 min"],
  ]) test(`${scenario}: Waiting content fits at ${width}px`, async ({ page }) => {
    await openInbox(page, scenario, width);
    await expect(waiting(page)).toContainText(copy);
    if (scenario === "paused" || scenario === "intake-off" || scenario === "unknown") {
      await expect(sweepButton(page)).toBeDisabled();
      await expect(waiting(page)).not.toContainText("Sweep estimate:");
    }
    await expectNoSideScroll(page);
  });
}

test("Waiting keeps worker count, blocked rows and partial discovery separate", async ({ page }) => {
  await openInbox(page, "board");
  await expect(page.getByRole("tab", { name: /^Inbox 2$/ })).toBeVisible();
  await expect(waiting(page)).toContainText("Waiting for the next sweep · 2");
  await expect(waiting(page)).toContainText("Age unknown");
  expect((await calls(page)).filter(({ name }) => name === "api.intakePending")).toHaveLength(1);
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(waiting(page)).toContainText("Support request");
  await expect(waiting(page)).toContainText("support");
  await expect(waiting(page)).not.toContainText("Missing project tag");
  await expect(addCard(page)).toHaveCount(0);
  await expect(importCard(page)).toHaveCount(0);
  await expect(sweepButton(page)).toHaveCount(0);
  await expect(waiting(page)).not.toContainText("Sweep estimate:");
  await page.getByRole("checkbox", { name: "All projects" }).uncheck();
  await openInbox(page, "github-error");
  await expect(waiting(page)).toContainText("Polish keyboard shortcuts");
  await expect(waiting(page)).toContainText("GitHub discovery failed");
  await expect(waiting(page)).not.toContainText("No requests waiting");
  await expect(page.getByRole("tab", { name: /^Inbox$/ })).toBeVisible();
  await openInbox(page, "blocked");
  await expect(waiting(page)).toContainText("Needs a look");
  await expect(waiting(page)).not.toContainText("No requests waiting");
  await expect(page.getByRole("tab", { name: /^Inbox$/ })).toBeVisible();
});

for (const [scenario, text] of [
  ["sweep-empty", "Nothing new to sweep."], ["sweep-busy", "A sweep is already running."],
  ["sweep-unwired", "Routing is not ready yet."], ["sweep-partial", "Claimed 1 request."],
] as const) test(`${scenario}: Sweep reports the actual worker reply`, async ({ page }) => {
  await openInbox(page, scenario);
  await sweepButton(page).click();
  await expect(waiting(page)).toContainText(text);
  if (scenario === "sweep-partial") await expect(waiting(page)).toContainText("Receipt failed");
  expect(await writes(page)).toEqual([{ name: "api.intakeSweep", input: { projectId: "project" } }]);
});

test("A pending Sweep completes only for the project captured at click", async ({ page }) => {
  await openInbox(page, "sweep-pending");
  await sweepButton(page).click();
  await expect(waiting(page)).toContainText("Sweeping…");
  await setFocus(page, "other");
  await expect(waiting(page)).not.toContainText("Sweeping…");
  await page.evaluate(() => { const harness = window as unknown as InboxHarness; harness.__releaseInbox(); });
  await expect(waiting(page)).not.toContainText("Claimed 1 request.");
  await focusMain(page);
  await expect(waiting(page)).toContainText("Claimed 1 request.");
  expect(await writes(page)).toEqual([{ name: "api.intakeSweep", input: { projectId: "project" } }]);
});

test("An aggregate blocked row resumes its original project, not the current focus", async ({ page }) => {
  await openInbox(page, "blocked-recovery");
  await fillAdd(page);
  await issueSwitch(page).click();
  await addButton(page).click();
  await expect(addCard(page)).toContainText("The original request is incomplete");
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await setFocus(page, "other");
  await expect(waiting(page).getByRole("button", { name: "Resume" })).toHaveCount(1);
  await waiting(page).getByRole("button", { name: "Resume" }).click();
  await expect(waiting(page)).toContainText("Request added.");
  expect((await writes(page)).at(-1)).toEqual({ name: "api.intakeResume", input: { projectId: "project", requestId: "I00000001" } });
});

test("Sweep rejection is unconfirmed and Retry only reads the captured project", async ({ page }) => {
  await openInbox(page, "sweep-rejected");
  await sweepButton(page).click();
  await expect(waiting(page).getByRole("alert")).toContainText("Sweep completion is unconfirmed: Sweep reply was lost.");
  await setFocus(page, "other");
  await expect(waiting(page)).not.toContainText("Sweep reply was lost");
  await focusMain(page);
  await expect(waiting(page).getByRole("alert")).toContainText("Sweep reply was lost");
  const count = (await calls(page)).filter(({ name }) => name === "api.intakePending").length;
  await waiting(page).getByRole("button", { name: "Retry" }).click();
  await expect.poll(async () => (await calls(page)).filter(({ name }) => name === "api.intakePending").length).toBe(count + 1);
  expect((await calls(page)).filter(({ name }) => name === "api.intakePending").at(-1)?.input).toEqual({ projectId: "project" });
  expect(await writes(page)).toHaveLength(1);
});

test("Waiting ignores delayed results from an old lease even on return to the same project", async ({ page }) => {
  await openSidebar(page, { tab: "Inbox", scenario: "shell-stubs", params: { inbox: "slow" } });
  await expect(page.getByText("Loading Inbox…", { exact: true })).toBeVisible();
  await setFocus(page, "other");
  await expect(waiting(page)).toContainText("Support request");
  await focusMain(page);
  await expect(waiting(page)).toContainText("Polish keyboard shortcuts");
  await page.evaluate(() => { const harness = window as unknown as InboxHarness; harness.__releaseInbox(); });
  await expect(waiting(page)).not.toContainText("Old lease request");
  await expect(page.getByRole("tab", { name: /^Inbox 2$/ })).toBeVisible();
});

test("Waiting preserves stale results and throttles passive refresh after failures", async ({ page }) => {
  await openInbox(page, "board");
  await expect(waiting(page)).toContainText("Polish keyboard shortcuts");
  await page.evaluate(() => { const harness = window as unknown as InboxHarness; harness.__setInboxFault("pending"); });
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

test("healthy production-style Inbox reads never admit mutations at the data boundary", async ({ page }) => {
  await openInbox(page, "production");
  await fillAdd(page);
  await expect(addButton(page)).toBeDisabled();
  await importCard(page).getByRole("checkbox", { name: /Dark mode toggle/ }).check();
  await expect(sendButton(page)).toBeDisabled();
  await expect(waiting(page).getByRole("button", { name: "Resume" })).toBeDisabled();
  await expect(sweepButton(page)).toBeDisabled();
  await expect(addCard(page)).toContainText("Live Inbox actions aren’t enabled yet.");
  const denied = await page.evaluate(() => { const harness = window as unknown as InboxHarness; return harness.__inboxBoundary(); });
  expect(denied).toEqual([true, true, true, true]);
  expect(await writes(page)).toEqual([]);
  expect((await calls(page)).filter(({ name }) => name.endsWith("Outcome"))).toEqual([]);
});

test("Inbox consumes each exact hint once and never refocuses on remount or refresh", async ({ page }) => {
  await openSidebar(page, { scenario: "shell-stubs", params: { inbox: "hint" }, waitUntilReady: false });
  const title = addCard(page).getByRole("textbox", { name: "Title" });
  await page.getByRole("button", { name: "Set hint 41" }).click();
  await expect(title).toBeFocused();
  await expect(page.getByRole("status", { name: "Consumed hints" })).toHaveText("41");
  await page.getByRole("button", { name: "Remount Inbox" }).click();
  await expect(title).not.toBeFocused();
  await page.getByRole("button", { name: "Refresh Inbox" }).click();
  await expect(title).not.toBeFocused();
  await page.getByRole("button", { name: "Set hint 99" }).click();
  await expect(title).toBeFocused();
  await expect(page.getByRole("status", { name: "Consumed hints" })).toHaveText("41,99");
});

const referenceStates = ["board", "paused", "intake-off", "github-error", "empty", "in-factory", "blocked", "add-incomplete", "add-lookup-error", "import-lost-middle"];
for (const scenario of referenceStates) test(`Inbox reference: ${scenario}`, async ({ page }) => {
  if (scenario === "import-lost-middle") await loseMiddle(page);
  else {
    await openInbox(page, scenario);
    if (scenario === "board") {
      const chore = addCard(page).getByRole("tab", { name: "Chore" });
      await chore.click();
      await chore.blur();
    } else if (scenario === "in-factory") {
      await importCard(page).getByRole("button", { name: "In factory (2)", exact: true }).click();
      await expect(importCard(page)).toContainText("In factory · Triage");
    } else if (scenario.startsWith("add-")) {
      await fillAdd(page);
      await addButton(page).click();
      await expect(addCard(page).getByRole("button", { name: "Check status" })).toBeVisible();
    }
  }
  await expect(waiting(page)).toBeVisible();
  const panel = page.getByRole("tabpanel", { name: /^Inbox/ });
  await expect(panel).not.toContainText(/duplicate check|Jev|Open factory|Workstreams/i);
  await expectNoSideScroll(page);
  await expect(panel).toMatchAriaSnapshot({ name: `inbox-${scenario}.aria.yml` });
  if (process.platform === "darwin") {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.move(0, 0);
    await expect(page).toHaveScreenshot(`inbox-${scenario}.png`, { fullPage: true });
  }
});

for (const width of SIDEBAR_WIDTHS) test(`Add wraps long input at ${width}px`, async ({ page }) => {
  await openInbox(page, "board", width);
  await fillAdd(page, "C".repeat(199));
  await expectNoSideScroll(page);
  await setFocus(page, "none");
  await expect(page.getByRole("tabpanel", { name: /^Inbox/ }).getByText("No project is focused. Focus a project or select All projects.")).toBeVisible();
  await expect(addCard(page)).toHaveCount(0);
});
