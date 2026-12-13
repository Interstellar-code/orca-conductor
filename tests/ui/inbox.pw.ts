import { expect, test, type Page } from "@playwright/test";
import { expectNoSideScroll, openSidebar, setFocus, SIDEBAR_WIDTHS } from "./harness";

type InboxCall = { name: string; input: Record<string, unknown> };
const calls = (page: Page) => page.evaluate(() => (window as unknown as { __inboxRequests: InboxCall[] }).__inboxRequests);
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
  await page.evaluate(() => (window as unknown as { __releaseInbox(): void }).__releaseInbox());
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

for (const width of SIDEBAR_WIDTHS) test(`Add wraps long input at ${width}px`, async ({ page }) => {
  await openInbox(page, "board", width);
  await fillAdd(page, "C".repeat(199));
  await expectNoSideScroll(page);
  await setFocus(page, "none");
  await expect(page.getByText("No project is focused. Focus a project or select All projects.")).toBeVisible();
  await expect(addCard(page)).toHaveCount(0);
});
