import { expect, test, type Page } from "@playwright/test";
import { openBoardPage } from "./board-harness";

type Input = { action?: string; search?: string; filter?: string; limit?: number; projectId?: string; numbers?: number[]; fields?: { openIssue: boolean }; target?: { repository: string; label: string } };
type Call = { name: string; input: Input };
type Batch = { batchId: string; target: { repository: string; label: string }; confirmed: { number: number; result: string; error?: string }[]; unresolved: number[]; unsent: number[]; failed: number[]; error: null };
type Controls = { calls: Call[]; mode: string; release?: () => void; failIssues: boolean; eligible: boolean; batch?: Batch | null; drift: boolean };
type FixtureWindow = Window & { __inboxCoverage: Controls };
type Reply = { manual: { enabled: boolean }; github: { enabled: boolean; readiness: string }; issues: { number: number; title: string; url: string }[]; counts: { notIn: number; all: number }; settings: { intake: { github: { repository: string } } } };
type FixtureOrca = { plugin: { request(name: string, input: Input, options?: unknown): Promise<Reply> } };
const controls = (page: Page) => page.evaluate(() => (window as unknown as FixtureWindow).__inboxCoverage);
const configure = (page: Page, values: Partial<Controls>) => page.evaluate((patch) => Object.assign((window as unknown as FixtureWindow).__inboxCoverage, patch), values);
const inbox = (page: Page) => page.getByRole("region", { name: "Inbox", exact: true });
const addCard = (page: Page) => page.getByRole("region", { name: "Add a request" });
const importCard = (page: Page) => page.getByRole("region", { name: "GitHub issues" });
const search = (page: Page) => importCard(page).getByRole("searchbox", { name: "Search open issues" });
const add = (page: Page) => addCard(page).getByRole("button", { name: "Add to factory" });
const issueSwitch = (page: Page) => addCard(page).getByRole("switch", { name: "Also open a GitHub issue" });
const actionCalls = async (page: Page, action: string) => (await controls(page)).calls.filter((call) => call.name === "api.boardInbox" && call.input.action === action);

async function open(page: Page, mode = "") {
  await page.addInitScript((initialMode) => {
    const state: Controls = { calls: [], mode: initialMode, failIssues: false, eligible: true, drift: false };
    (window as unknown as FixtureWindow).__inboxCoverage = state;
    let orca: FixtureOrca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => orca, set(value: FixtureOrca) {
      orca = value;
      const original = value.plugin.request.bind(value.plugin);
      const request = async (name: string, input: Input, options?: unknown): Promise<unknown> => {
        state.calls.push({ name, input });
        if (name === "api.intakeStatus" && ["manual-off", "github-off", "github-unknown"].includes(state.mode)) {
          const status = await original(name, input, options);
          if (state.mode === "manual-off") status.manual.enabled = false;
          else if (state.mode === "github-off") status.github.enabled = false;
          else status.github.readiness = "unknown";
          return status;
        }
        if (name === "api.factorySettings" && state.drift) {
          const result = await original(name, input, options);
          result.settings.intake.github.repository = "example/changed";
          return result;
        }
        if (name === "api.intakeIssues") {
          if (state.failIssues) { state.failIssues = false; throw new Error("Issue discovery did not answer."); }
          if (state.mode === "search" && input.search === "keep") {
            await new Promise<void>((resolve) => { state.release = resolve; });
          }
          if (state.mode === "cap") {
            const issues = Array.from({ length: 50 }, (_, index) => ({ number: index + 1, title: `Fixture issue ${index + 1}`, labels: [], state: "not-in-factory", author: null, createdAt: "2026-12-01T00:00:00Z", url: "https://github.com/example/software/issues/1", labeledAt: null, item: null }));
            return { repository: "example/software", label: "factory", counts: { notIn: 101, in: 0, all: 101 }, issues: input.search && !"fixture issue".includes(input.search) ? [] : issues };
          }
          const result = await original(name, input, options);
          if (state.mode === "outcomes" && result.issues.length) {
            result.issues.push({ ...result.issues[0], number: 99, title: "Removed issue", url: "https://github.com/example/software/issues/99" });
            result.counts.notIn++;
            result.counts.all++;
          }
          if (state.mode === "retry" && !state.eligible && input.limit) result.issues = result.issues.filter((row) => row.number !== 48);
          return result;
        }
        if (name === "api.boardInbox") {
          const target = { repository: "example/software", label: "factory" };
          if (state.mode === "lookup" && input.action === "add") return { state: "unknown", fields: input.fields, target: input.target, error: "Lookup did not answer", replyError: "Add reply was lost" };
          if (state.mode === "lookup" && input.action === "checkAdd" && state.calls.some((c) => c.input?.action === "add")) throw new Error("Lookup did not answer");
          if (state.mode === "abandoned" && input.action === "add") return { state: "incomplete", requestId: "I00000008", fields: input.fields, target: input.target, message: "GitHub unavailable" };
          if (state.mode === "abandoned" && input.action === "checkAdd" && state.calls.some((c) => c.input?.action === "add")) return { state: "abandoned" };
          if (state.mode === "sweep-lost" && input.action === "sweep") throw new Error("Sweep reply was lost.");
          if (state.mode === "sweep-pending" && input.action === "sweep") {
            await new Promise<void>((resolve) => { state.release = resolve; });
            return { ran: true, skipped: null, claimed: [{}], routed: 1, errors: [], at: new Date().toISOString(), nextAt: null };
          }
          if (state.mode === "retry" && input.action === "send") {
            const number = state.calls.filter((c) => c.name === name && c.input.action === "send").length;
            const tailFailure = number === 2 && input.numbers?.[0] === 45;
            const confirmed = number === 1 ? [{ number: 48, result: "error", error: "label refused" }] : tailFailure ? [{ number: 45, result: "error", error: "tail refused" }] : (input.numbers ?? []).map((n) => ({ number: n, result: "labelled" }));
            state.batch = { batchId: `batch-${number}`, target, confirmed, unresolved: [], unsent: number === 1 ? [45] : [], failed: number === 1 ? [48] : tailFailure ? [45] : [], error: null };
            return state.batch;
          }
          if (state.mode === "retry" && input.action === "acknowledgeSend") { const batch = state.batch; state.batch = null; return batch; }
          if (state.mode === "retry" && input.action === "checkSend") return state.batch ?? null;
          if (state.mode === "outcomes" && input.action === "send") return { batchId: "outcomes", target, confirmed: [{ number: 48, result: "already" }, { number: 45, result: "not-open" }, { number: 99, result: "not-found" }], unresolved: [], unsent: [], failed: [], error: null };
        }
        return original(name, input, options);
      };
      value.plugin.request = request as FixtureOrca["plugin"]["request"];
    } });
  }, mode);
  await openBoardPage(page, { tab: "inbox", feature: "inbox", production: true });
  await expect(addCard(page)).toBeVisible();
}

test("Board Inbox keeps the failed Add lookup draft locked without another write", async ({ page }) => {
  await open(page, "lookup");
  await addCard(page).getByRole("textbox", { name: "Title" }).fill("Recover this request");
  await add(page).click();
  await expect(addCard(page)).toContainText("Lookup did not answer");
  await expect(addCard(page).getByRole("textbox", { name: "Title" })).toHaveValue("Recover this request");
  await expect(add(page)).toBeDisabled();
  await addCard(page).getByRole("button", { name: "Check status" }).click();
  await expect(addCard(page)).toContainText("Lookup did not answer");
  expect(await actionCalls(page, "add")).toHaveLength(1);
});

test("Board Inbox clears the draft and issue choice after CLI abandonment", async ({ page }) => {
  await open(page, "abandoned");
  await addCard(page).getByRole("textbox", { name: "Title" }).fill("Abandoned request");
  await issueSwitch(page).click();
  await add(page).click();
  await expect(addCard(page)).toContainText("The original request is incomplete");
  await addCard(page).getByRole("button", { name: "Check status" }).click();
  await expect(addCard(page).getByRole("textbox", { name: "Title" })).toHaveValue("");
  await expect(issueSwitch(page)).not.toBeChecked();
  expect(await actionCalls(page, "add")).toHaveLength(1);
});

for (const mode of ["manual-off", "github-off", "github-unknown"]) test(`Board Inbox gates ${mode} independently`, async ({ page }) => {
  await open(page, mode);
  await addCard(page).getByRole("textbox", { name: "Title" }).fill("Manual request");
  if (mode === "manual-off") {
    await expect(add(page)).toBeDisabled();
    await expect(issueSwitch(page)).toBeEnabled();
  } else {
    await expect(issueSwitch(page)).toBeDisabled();
    await expect(add(page)).toBeEnabled();
    await add(page).click();
    await expect(addCard(page)).toContainText("Request added.");
    expect((await actionCalls(page, "add"))[0].input.fields?.openIssue).toBe(false);
  }
});

test("Board Inbox reports lost Sweep replies and Retry only reads", async ({ page }) => {
  await open(page, "sweep-lost");
  await inbox(page).getByRole("button", { name: /Run sweep now/ }).click();
  await expect(inbox(page).getByRole("alert")).toContainText("Sweep completion is unconfirmed: Sweep reply was lost.");
  const before = (await controls(page)).calls.filter((call) => call.name === "api.intakePending").length;
  await inbox(page).getByRole("alert").getByRole("button", { name: "Retry" }).click();
  await expect.poll(async () => (await controls(page)).calls.filter((call) => call.name === "api.intakePending").length).toBe(before + 1);
  expect((await controls(page)).calls.filter((call) => call.name === "api.intakePending").at(-1)?.input).toEqual({ projectId: "web" });
  expect(await actionCalls(page, "sweep")).toHaveLength(1);
});

test("Board Inbox scopes pending Sweep completion to its captured project", async ({ page }) => {
  await open(page, "sweep-pending");
  await inbox(page).getByRole("button", { name: /Run sweep now/ }).click();
  await expect(inbox(page)).toContainText("Sweeping…");
  await page.getByRole("tab", { name: "All projects", exact: true }).click();
  await expect(inbox(page)).not.toContainText("Sweeping…");
  await page.evaluate(() => (window as unknown as FixtureWindow).__inboxCoverage.release?.());
  await expect(inbox(page)).not.toContainText("Claimed 1 request.");
  await page.getByRole("tab", { name: "This project", exact: true }).click();
  await expect(inbox(page)).toContainText("Claimed 1 request.");
  expect((await actionCalls(page, "sweep"))[0].input.projectId).toBe("web");
});

test("Board Inbox rechecks eligibility and retains old failures when the unsent tail fails", async ({ page }) => {
  await open(page, "retry");
  await importCard(page).getByRole("checkbox", { name: /Keep report filters/ }).check();
  await importCard(page).getByRole("checkbox", { name: /Pin an agent/ }).check();
  await importCard(page).getByRole("button", { name: "Send 2 to factory" }).click();
  await expect(importCard(page)).toContainText("#48 · Error: label refused");
  await importCard(page).getByRole("button", { name: "Acknowledge results" }).click();
  await configure(page, { eligible: false });
  await importCard(page).getByRole("button", { name: "Retry eligible failures" }).click();
  await expect(importCard(page)).toContainText(/eligible/i);
  expect(await actionCalls(page, "send")).toHaveLength(1);
  await configure(page, { eligible: true });
  await importCard(page).getByRole("button", { name: "Send remaining issues" }).click();
  await expect(importCard(page)).toContainText("#45 · Error: tail refused");
  await importCard(page).getByRole("button", { name: "Acknowledge results" }).click();
  await importCard(page).getByRole("button", { name: "Retry eligible failures" }).click();
  await expect(importCard(page)).toContainText("#48 · Labelled");
  expect((await actionCalls(page, "send")).map((call) => call.input.numbers)).toEqual([[48, 45], [45], [48, 45]]);
  const relevant = (await controls(page)).calls.filter((call) => call.name === "api.intakeIssues" || (call.name === "api.boardInbox" && call.input.action === "send"));
  const sends = relevant.flatMap((call, index) => call.name === "api.boardInbox" ? [index] : []);
  for (const index of sends.slice(1)) {
    expect(relevant[index - 1]).toMatchObject({ name: "api.intakeIssues", input: { filter: "not-in", limit: 200 } });
  }
});

test("Board Inbox sends acknowledged failure and tail groups as separate fresh batches", async ({ page }) => {
  await open(page, "retry");
  const card = importCard(page);
  await card.getByRole("checkbox", { name: /Keep report filters/ }).check();
  await card.getByRole("checkbox", { name: /Pin an agent/ }).check();
  await card.getByRole("button", { name: "Send 2 to factory" }).click();
  await expect(card).toContainText("#48 · Error: label refused");
  await card.getByRole("button", { name: "Acknowledge results" }).click();
  await card.getByRole("button", { name: "Retry eligible failures" }).click();
  await expect(card).toContainText("#48 · Labelled");
  await card.getByRole("button", { name: "Acknowledge results" }).click();
  await card.getByRole("button", { name: "Send remaining issues" }).click();
  await expect(card).toContainText("#45 · Labelled");
  expect((await actionCalls(page, "send")).map((call) => call.input.numbers)).toEqual([[48, 45], [48], [45]]);
  const acknowledgements = await actionCalls(page, "acknowledgeSend");
  expect(acknowledgements.map((call) => call.input)).toEqual([
    expect.objectContaining({ batchId: "batch-1" }), expect.objectContaining({ batchId: "batch-2" }),
  ]);
});

test("Board Inbox reports terminal import outcomes separately", async ({ page }) => {
  await open(page, "outcomes");
  await importCard(page).getByRole("checkbox", { name: /Keep report filters/ }).check();
  await importCard(page).getByRole("checkbox", { name: /Pin an agent/ }).check();
  await importCard(page).getByRole("checkbox", { name: /Removed issue/ }).check();
  await importCard(page).getByRole("button", { name: "Send 3 to factory" }).click();
  for (const result of ["#48 · Already in factory", "#45 · Not open", "#99 · Not found"]) {
    await expect(importCard(page)).toContainText(result);
  }
  expect(await actionCalls(page, "send")).toHaveLength(1);
});

test("Board Inbox blocks changed GitHub targets and retains the manual fallback", async ({ page }) => {
  await open(page);
  await addCard(page).getByRole("textbox", { name: "Title" }).fill("Target changed");
  await issueSwitch(page).click();
  await importCard(page).getByRole("checkbox", { name: /Keep report filters/ }).check();
  await configure(page, { drift: true });
  await page.locator(".fb-header").getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(addCard(page)).toContainText("The GitHub target changed");
  await expect(add(page)).toBeDisabled();
  await expect(importCard(page)).toContainText("The GitHub target changed");
  await expect(importCard(page).getByRole("button", { name: "Send 1 to factory" })).toBeDisabled();
  expect(await actionCalls(page, "send")).toHaveLength(0);
  await issueSwitch(page).click();
  await add(page).click();
  await expect(addCard(page)).toContainText("Request added.");
  expect((await actionCalls(page, "add"))[0].input.fields?.openIssue).toBe(false);
});

test("Board Inbox keeps selections across searches and reports capped and empty results", async ({ page }) => {
  await open(page, "cap");
  const card = importCard(page);
  await expect(card).toContainText("Showing 50 of 101 open issues for this filter.");
  const first = card.getByRole("checkbox", { name: /^#1 Fixture issue 1 / });
  await first.check();
  await search(page).fill("nothing matches");
  await expect(card).toContainText("No issues match this search.");
  await expect(card).toContainText("1 selected");
  await expect(card).not.toContainText("Showing 50");
  await search(page).fill("fixture issue");
  await expect(first).toBeChecked();
  await expect(card.getByRole("checkbox")).toHaveCount(50);
});

test("Board Inbox throttles passive issue reads for one minute and backs off failures for five", async ({ page }) => {
  const at = (seconds: number) => page.clock.setFixedTime(new Date(Date.UTC(2026, 11, 8, 17) + seconds * 1000));
  await page.clock.install({ time: new Date("2026-12-08T17:00:00Z") });
  await open(page);
  const card = importCard(page);
  const issue = card.getByRole("checkbox", { name: /Keep report filters/ });
  await expect(issue).toBeVisible();
  const reads = async () => (await controls(page)).calls.filter((call) => call.name === "api.intakeIssues").length;
  const initial = await reads();
  const tick = async (after: number) => {
    await at(after);
    await page.clock.runFor(3_000);
  };
  await tick(59);
  expect(await reads()).toBe(initial);
  await configure(page, { failIssues: true });
  await tick(60);
  await expect(card.getByRole("alert")).toContainText("Issue discovery did not answer.");
  await expect(issue).toBeVisible();
  expect(await reads()).toBe(initial + 1);
  await tick(359);
  await expect(card.getByRole("alert")).toContainText("Issue discovery did not answer.");
  expect(await reads()).toBe(initial + 1);
  await tick(360);
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(await reads()).toBe(initial + 2);
  await configure(page, { failIssues: true });
  await tick(420);
  await expect(card.getByRole("alert")).toContainText("Issue discovery did not answer.");
  await card.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(await reads()).toBe(initial + 4);
});

test("Board Inbox debounces issue search and discards a stale response", async ({ page }) => {
  await open(page, "search");
  await expect(importCard(page).getByText("Keep report filters after a refresh")).toBeVisible();
  await search(page).fill("keep");
  await expect.poll(async () => (await controls(page)).calls.filter((call) => call.name === "api.intakeIssues" && call.input.search === "keep").length).toBe(1);
  await search(page).clear();
  await search(page).pressSequentially("pin");
  await expect(importCard(page).getByText("Pin an agent per role")).toBeVisible();
  await page.evaluate(() => (window as unknown as FixtureWindow).__inboxCoverage.release?.());
  await expect(importCard(page).getByText("Keep report filters after a refresh")).toHaveCount(0);
  expect((await controls(page)).calls.filter((call) => call.name === "api.intakeIssues" && call.input.search).map((call) => call.input.search)).toEqual(["keep", "pin"]);
});
