import { expect, test, type Page } from "@playwright/test";
import { buildSync } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { approvalScenes, inboxScenes, sideScenes, jevNow } from "../../dev/board-jev-fixtures";
import type { ownerHost } from "../../dev/jev-owner-host";
import type { OrcaAdapter } from "../../src/worker/adapter";
import { createBoardApi } from "../../src/worker/board-api";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll, openSidebar } from "./harness";
import { bind } from "./jev-binding";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const calls = (page: Page, method: string) => page.evaluate(name => window.__jevRequests.filter(r => r.name === `api.${name}`).map(r => r.input), method);
const side = (page: Page, scenario: string, tab: "Approvals" | "Inbox" = "Approvals", theme: "dark" | "light" = "dark") =>
  openSidebar(page, { tab, theme, clock: new Date(jevNow), params: { scenario, approvals: "worker:empty", inbox: "board" } });
const entry = "API connection";
const close = "Same as #33, close it";
const release = "Not a duplicate";
const setup = "side-jev-sheet";
const question = "Is this the same as #33?";
const failed = "Issue close not confirmed. This item is still held.";
const history = "Decided by Jev · showing 2 of 29";
const today = "Decided by Jev today · 5. Each can be undone for 24 h in the factory.";
const refused = "Undo unavailable: this item has shipped or ended.";
const scenes = [...approvalScenes, ...inboxScenes, ...sideScenes];
const labels: Record<typeof scenes[number], string> = {
  "advice-plan": "Advice only: plan gates stay yours", "advice-ui-below": "Jev leans pass (0.71) but needs 0.85, so it is yours",
  "advice-escalation": "one more round on Claude · Opus 5.5", "advice-out-of-credits": "retry:Claude · Opus 5.5",
  "advice-loading": "Review", "advice-error": "Could not read the decision model connection.",
  "jev-list": history, "jev-list-empty": "No decisions by Jev yet.", "jev-list-error": "Decisions unknown",
  "jev-list-partial": "Some projects’ decisions are unavailable.", "jev-undo": "Decision undone.", "jev-undo-refused": refused,
  "jev-undo-pending": "The check has not reopened.", "jev-undo-released": "already released dependent work",
  "approvals-jev-off": "Waiting on you", "approvals-jev-history-off": history, "approvals-jev-never-connected": "Waiting on you",
  "approvals-no-principal": "Undo in the Conductor sidebar under Approvals.", "inbox-goes-to-jev": "Conductor decides (Jev)",
  "inbox-routed-jev": "Routed by Jev · 0.91", "inbox-you-routed": "You routed (Jev said Fix at 0.71, below 0.85, so you picked)",
  "inbox-dupe": question, "inbox-dupe-close-fails": failed, "inbox-no-principal": "Review this duplicate in the Conductor sidebar under Inbox.",
  "inbox-jev-off": "Goes to", "inbox-jev-history-off": "Jev · Triage 0.92", "inbox-dupe-jev-history-off": question,
  "inbox-read-error": "Could not load routes and duplicate checks.", "side-approvals-jev": today, "side-approvals-jev-history-off": today,
  "side-approvals-no-principal": today, "side-jev-setup-unavailable": "Setup unavailable: Orca does not yet verify the owner for this action.",
  "side-jev-sheet": "API key", "side-jev-off": "Nothing waiting on you", "side-multiple-undo": "#242 Update checkout",
  "side-multiple-duplicates": question, "side-disconnected-owner-actions": "#242 Update checkout", "side-page-error": "Could not load more decisions.",
};

function isSidebar(scene: string): scene is typeof sideScenes[number] {
  return scene.startsWith("side-");
}

for (const scenario of scenes) for (const theme of ["dark", "light"] as const) test(`${scenario} ${theme}`, async ({ page }) => {
  const panel = isSidebar(scenario);
  const inbox = scenario.startsWith("inbox-") || scenario === "side-multiple-duplicates";
  const dialog = scenario === setup || scenario === "side-jev-setup-unavailable";
  const env = scenario === setup ? await bind(page, "decisions-sheet", true) : null;
  const errors: string[] = [];
  try {
    if (panel) {
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      await side(page, scenario, inbox ? "Inbox" : "Approvals", theme);
    } else errors.push(...await openBoardPage(page, { scenario, theme }));
    const target = dialog ? page.getByRole("dialog", { name: "Jev API connection" }) : panel ? page.getByRole("tabpanel")
      : page.locator(inbox ? ".board-inbox" : ".board-approvals");
    if (dialog) await button(page, entry).click();
    if (scenario === "jev-undo" || scenario === "jev-undo-refused") {
      await button(page, "Undo").click();
      await expect(target.getByRole("status").filter({ hasText: scenario === "jev-undo" ? "Decision undone." : refused })).toBeFocused();
      expect(await calls(page, "undoJevDecision")).toEqual([{ decisionId: "decision-0", expectedRevision: 7, operationId: expect.any(String) }]);
    }
    if (scenario === "inbox-dupe-close-fails") {
      await button(page, close).click();
      await expect(target).toContainText(failed);
      expect(await calls(page, "duplicateAnswer")).toEqual([{ itemId: "item-0", answer: "duplicate", ofRef: "#33", expectedRevision: 4, operationId: expect.any(String) }]);
      await page.reload();
      await expect(target).toContainText(question);
      expect(await calls(page, "duplicateAnswer")).toEqual([]);
    }
    await expect(target).toContainText(labels[scenario]);
    if (dialog) {
      await expect(target).toContainText("Only the question and the listed fields leave this Mac.");
      if (!env) {
        await expect(target.locator("input,select,[role=switch]")).toHaveCount(0);
        await expect(target.getByRole("button")).toHaveCount(1);
        expect(await page.evaluate(() => window.__jevRequests.filter(r => /^api\.jev(?!Status|Models)/.test(r.name)))).toEqual([]);
      } else await expect(target.getByRole("switch")).toBeDisabled();
    }
    if (scenario.endsWith("-jev-off") || scenario.endsWith("never-connected")) await expect(page.locator("body")).not.toContainText(/Jev/i);
    const advice = target.locator('aside[aria-label="Advice only"]');
    if (["advice-plan", "advice-ui-below", "advice-escalation", "advice-out-of-credits", "side-approvals-jev"].includes(scenario)) {
      await expect(advice).toContainText("Jev: ");
      await expect(advice.getByRole("button")).toHaveCount(0);
      await expect(advice.locator(".badge").first()).toHaveText(/^0\.\d\d$/);
      if (scenario === "advice-ui-below") await expect(advice).toContainText("Decision point: UI check");
      if (scenario.includes("escalation") || scenario.includes("credits")) await expect(advice).toContainText("so it is yours");
    }
    if (scenario.endsWith("history-off") || scenario === "advice-loading" || scenario === "advice-error") {
      await expect(advice).toHaveCount(0);
      await expect(target).not.toContainText("Conductor decides (Jev)");
    }
    if (["jev-list", "approvals-jev-history-off", "side-approvals-no-principal"].includes(scenario)) await expect(button(page, "Undo")).toHaveCount(1);
    if (["side-approvals-jev", "jev-undo-pending", "jev-undo-released", "jev-undo-refused", "jev-undo", "approvals-no-principal"].includes(scenario)) await expect(button(page, "Undo")).toHaveCount(0);
    if (scenario === "jev-list") await expect(target).toContainText("Switched ui to Sonnet 5.5 instead of waiting");
    if (scenario === "inbox-no-principal") await expect(button(page, close)).toHaveCount(0);
    const supplemental = target.locator("ul.inbox-issues:has(+ .board-inbox-queue)");
    if (scenario.startsWith("inbox-dupe") || scenario === "inbox-no-principal") {
      await expect(supplemental).toContainText(question);
      await expect(supplemental).not.toContainText(/Jev|0\.91/);
      await expect(button(page, release)).toHaveCount(scenario === "inbox-no-principal" ? 0 : 1);
    }
    if (scenario === "inbox-jev-off") {
      await expect(page.locator(".inbox-add-options select option").first()).toHaveText("Auto");
      await expect(target).not.toContainText(/Ordinary (rule|fallback) route/);
      await expect(supplemental).toHaveCount(0);
    }
    if (scenario === "inbox-routed-jev" || scenario === "inbox-jev-history-off") {
      await expect(supplemental.locator(".badge").filter({ hasText: /Jev/ })).toHaveText(["Routed by Jev · 0.91", "Jev · Triage 0.92"]);
      await expect(target).not.toContainText(/Jev · Triage 0\.91|Routed by Jev · 0\.92/);
    }
    const select = page.locator(".inbox-add-options select");
    for (const width of panel ? [400, 480, 560] : BOARD_WIDTHS) {
      await page.setViewportSize({ width, height: panel ? 1000 : 900 });
      if (scenario === "inbox-goes-to-jev") {
        await expect(select).toHaveAttribute("title", "Auto · intake rules decide, then Jev");
        expect(await select.evaluate(el => {
          const style = getComputedStyle(el);
          const context = document.createElement("canvas").getContext("2d")!;
          context.font = style.font;
          return el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
            - context.measureText((el as HTMLSelectElement).selectedOptions[0].text).width;
        })).toBeGreaterThanOrEqual(20);
      }
      await expectNoSideScroll(page);
      expect(await target.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
      await expect(target).toMatchAriaSnapshot({ name: `jev-approvals/${scenario}-${width}.aria.yml` });
      await expectLook(page, target, `jev-approvals/${scenario}-${theme}-${width}.png`);
      if (dialog) {
        expect(await target.evaluate(el => el.contains(document.activeElement))).toBe(true);
        await page.keyboard.press("Escape");
        await expect(button(page, entry)).toBeFocused();
        if (width !== 560) await button(page, entry).click();
      }
    }
    if (scenario === "jev-list-error" || scenario === "inbox-read-error" || scenario === "side-page-error" || scenario === "advice-error") {
      await button(page, "Retry").first().click();
      await expect(target).not.toContainText(labels[scenario]);
      if (scenario === "side-page-error") await expect(button(page, "Undo")).toHaveCount(3);
      if (scenario === "jev-list-error") await expect(target).toContainText(history);
    }
    if (scenario === "inbox-goes-to-jev") {
      await select.selectOption("jev");
      await expect(select).toHaveAttribute("title", "Conductor decides (Jev)");
      await expect(target).toContainText("Intake rules run first");
      await select.selectOption("development/planning");
      await expect(select).toHaveAttribute("title", "Development · Planning");
    }
    if (scenario === "advice-loading") {
      await page.evaluate(() => window.__releaseJevStatus());
      await expect(advice).toContainText("Jev advises");
    }
    if (scenario === "approvals-jev-never-connected") {
      await button(page, "Inbox").click();
      await expect(page.locator(".board-inbox")).toBeVisible();
      await expect(page.locator("body")).not.toContainText(/Jev/i);
      await side(page, "side-jev-off");
      for (const tab of ["Overview", "Inbox", "Approvals", "Runs"]) {
        await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
        await expect(page.locator("body")).not.toContainText(/Jev/i);
      }
    }
    if (scenario.endsWith("no-principal") && !panel) {
      await button(page, "Open Conductor sidebar").last().click();
      expect(await calls(page, "openConductorPanel")).toHaveLength(1);
      expect(await calls(page, "duplicateAnswer")).toEqual([]);
      expect(await calls(page, "undoJevDecision")).toEqual([]);
    }
    expect(errors).toEqual([]);
  } finally { await env?.close(); }
});

for (const theme of ["light", "dark"] as const) test(`Jev text meets AA against the rendered card and badge fills: ${theme}`, async ({ page }) => {
  const advice = ".jev-advice strong, .jev-advice .badge, .jev-advice .muted";
  for (const [scenario, selector, count] of [
    ["advice-plan", advice, 4], ["advice-ui-below", advice, 4], ["advice-escalation", advice, 4],
    ["advice-out-of-credits", advice, 4], ["jev-list", "article .badge", 2],
    ["inbox-routed-jev", ".badge", 2], ["inbox-you-routed", ".badge", 1],
    ["side-approvals-jev", `${advice}, button`, 5], ["side-approvals-no-principal", advice, 4],
  ] as const) {
    if (isSidebar(scenario)) await side(page, scenario, "Approvals", theme);
    else await openBoardPage(page, { scenario, theme });
    const text = page.locator(selector).filter({ hasText: /Advice only|Jev|^0\.\d\d$/ });
    await expect(text).toHaveCount(count);
    const ratios = await text.evaluateAll(nodes => {
      const ctx = document.createElement("canvas").getContext("2d")!;
      const luminance = () => {
        const [r, g, b] = Array.from(ctx.getImageData(0, 0, 1, 1).data, byte => {
          const x = byte / 255;
          return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      return nodes.map(node => {
        const layers = [];
        for (let el: Element | null = node; el; el = el.parentElement) layers.unshift(getComputedStyle(el).backgroundColor);
        ctx.clearRect(0, 0, 1, 1);
        for (const fill of layers) { ctx.fillStyle = fill; ctx.fillRect(0, 0, 1, 1); }
        const background = luminance();
        ctx.fillStyle = getComputedStyle(node).color;
        ctx.fillRect(0, 0, 1, 1);
        const ink = luminance();
        return (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05);
      });
    });
    expect(Math.min(...ratios), `${scenario}: ${ratios.join(", ")}`).toBeGreaterThanOrEqual(4.5);
  }
});

test("delegation keeps intake rules first and explicit destinations survive submission", async ({ page }) => {
  await openBoardPage(page, { scenario: "inbox-goes-to-jev" });
  const select = page.locator(".inbox-add-options select");
  for (const [option, target] of [["jev", null], ["development/planning", { workstream: "development", block: "planning" }]] as const) {
    await select.selectOption(option);
    await expect(select).toHaveValue(option);
    await page.locator(".inbox-card input").first().fill("Check checkout");
    await button(page, "Add to factory").click();
    const request = await page.evaluate(() => {
      const fixture = window as unknown as { __boardRequests: { name: string; input: { action?: string; fields?: { goesTo: unknown } } }[] };
      return fixture.__boardRequests.filter(row => row.name === "api.boardInbox" && row.input.action === "add").at(-1)?.input;
    });
    expect(request?.fields?.goesTo).toEqual(target);
    await page.reload();
  }
});

test("disconnected panel uses every eligible revision, including page two and manual duplicates", async ({ page }) => {
  await side(page, "side-disconnected-owner-actions");
  const undo = button(page, "Undo");
  await expect(undo).toHaveCount(3);
  for (let n = 0; n < 3; n++) {
    await undo.first().click();
    await expect(undo).toHaveCount(2 - n);
  }
  const undos = await calls(page, "undoJevDecision");
  expect(undos).toEqual([0, 2, 100].map(i => ({ decisionId: `decision-${i}`, expectedRevision: 7 + i, operationId: expect.any(String) })));
  await page.getByRole("tab", { name: /^Inbox/ }).click();
  await expect(button(page, release)).toHaveCount(3);
  await expect(button(page, "Same as #35, close it")).toHaveCount(0);
  await button(page, "Same as #31, close it").click();
  await expect(button(page, release)).toHaveCount(2);
  await button(page, release).first().click();
  await button(page, release).click();
  await expect(button(page, release)).toHaveCount(0);
  const actions = await calls(page, "duplicateAnswer");
  expect(actions).toEqual([0, 1, 2].map(i => ({ itemId: `item-${i}`, expectedRevision: 4 + i, operationId: expect.any(String),
    ...(i ? { answer: "not-a-duplicate" } : { answer: "duplicate", ofRef: "#31" }) })));
  expect(new Set([...undos, ...actions].map(r => r.operationId)).size).toBe(6);
});

function heldReply() {
  let resolve!: () => void;
  const promise = new Promise<void>(release => { resolve = release; });
  return { promise, resolve };
}

for (const kind of ["expired", "done", "stale", "not-undoable", "unreadable", "busy", "worker-error", "pending-not-reopened",
  "ok-with-cleanup-pending", "registry", "transport"]) test(`Undo response: ${kind}`, async ({ page }) => {
  const wait = heldReply();
  await page.exposeFunction("__jevOwner", async () => {
    await wait.promise;
    if (kind === "transport") throw new Error("Lost connection");
    if (kind === "registry") return { ok: false, code: "GRANT_FORBIDDEN", error: "Not verified." };
    if (kind === "ok-with-cleanup-pending") return { kind, ok: true, message: "Cleanup remains.", workspaceId: "ws-2", worktreePath: "/checkout", failures: ["Stop not confirmed."] };
    return { kind, message: `Worker verdict: ${kind}` };
  });
  await openBoardPage(page, { scenario: "jev-undo" });
  const undo = button(page, "Undo");
  await undo.click();
  await expect(button(page, "Undo pending…")).toBeDisabled();
  await expect(page.locator("body")).not.toContainText("Decision undone.");
  const other = button(page, "Refresh").first();
  if (kind === "ok-with-cleanup-pending") await other.focus();
  wait.resolve();
  const expected = kind === "transport" ? "Could not reach the worker" : kind === "registry" ? "The owner action was refused: Not verified."
    : kind === "ok-with-cleanup-pending" ? "Cleanup remains." : `Worker verdict: ${kind}`;
  await expect(page.locator("body")).toContainText(expected);
  await expect.poll(async () => (await calls(page, "decisions")).length).toBeGreaterThan(1);
  if (kind === "ok-with-cleanup-pending") {
    await expect(page.locator("body")).toContainText("ws-2 · /checkout · Stop not confirmed.");
    await expect(other).toBeFocused();
  }
  if (kind === "pending-not-reopened" || kind === "ok-with-cleanup-pending") await expect(undo).toHaveCount(0);
  expect(await calls(page, "undoJevDecision")).toHaveLength(1);
});

for (const kind of ["registry", "transport"]) test(`duplicate ${kind} refusal stays separate from a failed close`, async ({ page }) => {
  const wait = heldReply();
  await page.exposeFunction("__jevOwner", async () => {
    await wait.promise;
    if (kind === "transport") throw new Error("Disconnected");
    return { ok: false, error: "Panel refused." };
  });
  await openBoardPage(page, { scenario: "inbox-dupe-jev-history-off" });
  await button(page, close).click();
  await expect(button(page, release)).toBeDisabled();
  await expect(button(page, close)).toBeDisabled();
  wait.resolve();
  await expect(page.locator("body")).toContainText(kind === "transport" ? "Could not reach the worker" : "Panel refused.");
  await expect(page.locator("body")).not.toContainText(failed);
  await expect(button(page, release)).toBeEnabled();
  expect(await calls(page, "duplicateAnswer")).toHaveLength(1);
});

test("sidebar count opens the root workspace’s Approvals through openBoard", async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), "jev-open-"));
  const tabs: string[] = [];
  const adapter = {
    orca: { host: { call: async (method: string) => {
      if (method === "project.list") return { projects: [{ id: "project", name: "web", path: root, hostId: "local" }] };
      if (method === "workspace.open") return { opened: true };
      throw new Error(method);
    } } },
    focusedWorkspace: async () => ({ workspaceId: "feature" }),
    listWorkspaces: async () => [{ id: "main", projectId: "project", path: root, hostId: "local" }],
    openFile: async (id: string, path: string) => { tabs.push(`${id}/${path}`); },
  } as unknown as OrcaAdapter;
  const api = createBoardApi({ adapter, changed() {} });
  try {
    await page.exposeFunction("__openBoardWorker", (input: Parameters<typeof api.openBoard>[0]) => api.openBoard(input));
    await side(page, "side-approvals-jev");
    await button(page, today).click();
    await expect.poll(() => tabs).toEqual(["main/.conductor/runs/factory.factory-board.json"]);
    expect(await api.boardRoute({ projectId: "project" })).toEqual({ tab: "approvals" });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("verified dashboard tests the saved model, confirms changes and disconnects without retaining the key", async ({ page, context }) => {
  const board = await context.newPage();
  const review = await context.newPage();
  const env = await bind(page, "decisions-sheet", true, review, board);
  try {
    await openSidebar(review, { params: { review: "settings" }, clock: null });
    await openBoardPage(board, { scenario: "decisions-sheet" });
    await side(page, setup);
    await button(page, entry).click();
    const key = page.getByLabel("API key");
    const enable = page.getByRole("switch", { name: "Use Jev for decisions" });
    await key.fill("test-key-not-real");
    await button(page, "Save key").click();
    await expect(key).toHaveValue("");
    await button(page, "Refresh models").click();
    await page.getByLabel("Default model").selectOption("jev-latest");
    await expect(enable).toBeDisabled();
    await button(review, "Confirm save").click();
    await expect(page.getByLabel("Default model")).toHaveValue("jev-latest");
    await expect(enable).toBeDisabled();
    await button(page, "Test connection").click();
    await enable.click();
    await button(review, "Confirm save").click();
    await expect(enable).toBeChecked();
    await button(page, "Disconnect").click();
    await button(page, "Confirm disconnect").click();
    await expect(page.getByRole("dialog")).toContainText("Disconnected.");
    expect(env.host.acceptedKey()).toBe(true);
    expect(await calls(page, "jevSetKey")).toHaveLength(1);
    expect(await calls(page, "jevTest")).toMatchObject([{ model: "jev-latest" }]);
    expect(await page.evaluate(() => JSON.stringify([window.__jevRequests, localStorage, sessionStorage]))).not.toContain("test-key-not-real");
  } finally { await env.close(); }
});

test("verified dashboard recovers an interrupted key change", async ({ page }) => {
  const env = await bind(page, "decisions-sheet-recover", true);
  try {
    await side(page, setup);
    await button(page, entry).click();
    await expect(button(page, "Save key")).toBeDisabled();
    await button(page, "Recover connection").click();
    await expect(button(page, "Save key")).toBeEnabled();
    expect(await calls(page, "jevRecover")).toHaveLength(1);
  } finally { await env.close(); }
});

for (const action of ["close", "fail", "release", "direct-close"]) test(`real registry: ${action === "direct-close"
  ? "duplicate metadata is not routing history before or after close" : `Undo reopens a held duplicate, then ${action}`}`, async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), "jev-owner-"));
  const file = join(root, "owner.mjs");
  buildSync({ entryPoints: ["dev/jev-owner-host.ts"], outfile: file, platform: "node", format: "esm", bundle: true });
  // Load the isolated worker bundle rather than resolving its JSON imports through Playwright.
  const worker = await import(pathToFileURL(file).href) as { ownerHost: typeof ownerHost };
  const host = await worker.ownerHost(root, action === "fail");
  try {
    await page.exposeFunction("__jevReads", host.read);
    await page.exposeFunction("__jevOwner", host.owner);
    if (action === "direct-close") {
      expect((await host.item())?.route).toMatchObject({ source: "jev", jev: { answer: "#33", score: 0.91 } });
      await openBoardPage(page, { scenario: "inbox-no-principal" });
      const held = page.locator("li.inbox-issue").filter({ hasText: question });
      await expect(held).toContainText("#42");
      await expect(held).not.toContainText(/Jev|0\.91/);
      await side(page, "side-disconnected-owner-actions", "Inbox");
    } else {
      await side(page, "side-disconnected-owner-actions");
      const row = page.getByRole("article").filter({ hasText: "#42" });
      await row.getByRole("button", { name: "Undo" }).click();
      const [undo] = await calls(page, "undoJevDecision");
      await expect.poll(async () => (await host.item())?.flow?.awaiting?.token).toBe(undo.operationId);
      expect(host.writes).toEqual([]);
      await page.getByRole("tab", { name: /^Inbox/ }).click();
    }
    await expect(button(page, close)).toBeEnabled();
    expect(host.writes).toEqual([]);
    await button(page, action === "release" ? release : close).click();
    if (action === "fail") {
      await expect(page.locator("body")).toContainText(failed);
      await page.reload();
      await page.getByRole("tab", { name: /^Inbox/ }).click();
      await expect(page.locator("body")).toContainText(failed);
      expect((await host.item())?.duplicate?.review?.phase).toBe("failed");
    } else {
      await expect(button(page, close)).toHaveCount(0);
      const item = await host.item();
      expect(item?.duplicate?.review?.phase).toBe(action === "release" ? "released" : "closed");
      if (action === "release") expect(item?.visits).toHaveLength(1);
      if (action === "direct-close") {
        await openBoardPage(page, { scenario: "inbox-jev-history-off" });
        const history = page.locator("ul.inbox-issues:has(+ .board-inbox-queue)");
        await expect(history).toContainText("Jev · support/tri 0.91");
        await expect(history).not.toContainText(/#42|#33/);
      }
    }
    expect(host.writes).toEqual(action === "release" ? [] : [
      { action: "comment", number: 42, body: expect.stringContaining("#33") }, { action: "close", number: 42 },
    ]);
  } finally { host.stop(); await rm(root, { recursive: true, force: true }); }
});
