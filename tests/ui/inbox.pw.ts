import { expect, test, type Page } from "@playwright/test";
import { expectNoSideScroll, openSidebar, setFocus, SIDEBAR_WIDTHS } from "./harness";

type InboxCall = { name: string; input: Record<string, unknown> };
interface InboxHarness { __inboxRequests: InboxCall[]; __releaseInbox(): void; __resolveInboxSend(): void }
const calls = (page: Page) => page.evaluate(() => {
  const harness = window as unknown as InboxHarness;
  return harness.__inboxRequests;
});
const writes = async (page: Page) => (await calls(page)).filter(({ name }) => ["api.intakeAdd", "api.intakeResume", "api.intakeSend", "api.intakeSweep"].includes(name));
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
  await setFocus(page, "main");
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
  await card.getByRole("button", { name: "In factory (2)" }).click();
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
  await card.getByRole("button", { name: "In factory (0)" }).click();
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

for (const width of SIDEBAR_WIDTHS) test(`Add wraps long input at ${width}px`, async ({ page }) => {
  await openInbox(page, "board", width);
  await fillAdd(page, "C".repeat(199));
  await expectNoSideScroll(page);
  await setFocus(page, "none");
  await expect(page.getByText("No project is focused. Focus a project or select All projects.")).toBeVisible();
  await expect(addCard(page)).toHaveCount(0);
});
