import { expect, test, type Locator, type Page } from "@playwright/test";
import { buildSync } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readoutScenes } from "../../dev/board-jev-fixtures";
import type { ownerHost } from "../../dev/jev-owner-host";
import type { WorkstreamReview } from "../../src/shared/workstream-review";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll, openSidebar, SIDEBAR_WIDTHS } from "./harness";

type Scene = typeof readoutScenes[number];
const button = (where: Page | Locator, name: string) => where.getByRole("button", { name, exact: true });
const calls = (page: Page, method: string) => page.evaluate(name => window.__jevRequests.filter(r => r.name === `api.${name}`).map(r => r.input), method);
const noJev = (page: Page) => expect(page.locator("body")).not.toContainText(/Jev/i);

async function capture(page: Page, target: Locator, scenario: Scene | "ws-verdict-error", width: number, theme: string) {
  await expect(target).toBeVisible();
  if (scenario.endsWith("-jev-off")) await noJev(page);
  await expect(page.locator("body")).not.toContainText(/Local model|Ubuntu|Approvals order|Injection screen/);
  await expectNoSideScroll(page);
  const key = `readout-${scenario}-${width}`;
  await expect(target).toMatchAriaSnapshot({ name: `${key}.aria.yml` });
  await expectLook(page, target, `${key}-${theme}.png`);
}

const actions: Record<string, string> = {
  "activity-jev-undo": "Decision undone.", "activity-jev-history-off": "Decision undone.",
  "activity-jev-undo-refused": "Undo unavailable: this item has shipped or ended.",
  "activity-jev-cleanup": "Decision undone. Run cleanup is pending.",
  "activity-jev-busy": "Another Undo is in progress.", "activity-jev-stale": "This decision changed.",
  "activity-jev-transport": "Could not reach the worker. Refresh to check the result.",
  "activity-jev-registry": "The owner action was refused: Not authorized.",
};

for (const scenario of readoutScenes) {
  // The two actual role editors use their existing project and wizard openers in their own suites.
  if (scenario.startsWith("role-start-") || scenario === "jev-never-connected") continue;
  const side = scenario.startsWith("side-");
  for (const width of side ? SIDEBAR_WIDTHS : BOARD_WIDTHS) for (const theme of ["dark", "light"] as const) {
    test(`${scenario} ${width} ${theme}`, async ({ page }) => {
      const look = (target: Locator) => capture(page, target, scenario, width, theme);
      if (side) {
        await openSidebar(page, { tab: "Overview", width, theme, params: { scenario, overview: "board" } });
        const overview = page.locator(".sidebar-overview");
        await expect(overview).toContainText("Open Activity");
        if (scenario === "side-overview-jev") {
          for (const text of ["Jev decided 5 more today", "Jev advises: approve", "Jev leans pass (0.71) but needs 0.85", "Jev: Plan check: docs/plan.md · 0.91"]) {
            await expect(overview).toContainText(text);
          }
        }
        await look(overview);
        return;
      }
      const errors = await openBoardPage(page, { scenario, width, theme, production: true });
      if (scenario.startsWith("overview-")) {
        const diagram = page.locator(".overview-diagram-stage");
        const node = diagram.getByRole("button", { name: /^Jev/ });
        await expect(diagram).toBeVisible();
        if (scenario === "overview-jev-status-error" || scenario === "overview-status-error-jev-off") {
          const alert = page.getByRole("alert").filter({ hasText: "Could not read the decision model connection." });
          await look(alert);
          await noJev(page);
          await expect(node).toHaveCount(0);
          await button(alert, "Retry").click();
          await expect(alert).toHaveCount(0);
          if (scenario === "overview-status-error-jev-off") await noJev(page);
          else await expect(node).toHaveAccessibleName("Jev, the decision model: 29 decided today. Show recent decisions");
        } else if (scenario === "overview-jev-off" || scenario === "overview-jev-loading") {
          await expect(node).toHaveCount(0);
          await look(diagram);
          if (scenario === "overview-jev-loading") {
            await page.evaluate(() => window.__releaseJevStatus());
            await expect(node).toHaveAccessibleName("Jev, the decision model: 29 decided today. Show recent decisions");
          }
        } else {
          await expect(node).toBeVisible();
          await expect(diagram).toContainText("ask");
          await expect(diagram).toContainText("answer + how sure");
          if (scenario === "overview-jev") {
            await expect(node).toHaveAccessibleName("Jev, the decision model: 29 decided today. Show recent decisions");
            await look(diagram);
          } else {
            await node.press("Enter");
            const dialog = page.getByRole("dialog", { name: "Conductor ⇄ Jev · last round trips" });
            await expect(dialog).toBeVisible();
            const position = (await node.boundingBox())!;
            const box = (await dialog.boundingBox())!;
            expect(box.y >= position.y + position.height || box.y + box.height <= position.y).toBe(true);
            expect(box.y).toBeGreaterThanOrEqual(0);
            expect(box.y + box.height).toBeLessThanOrEqual(page.viewportSize()!.height);
            if (scenario === "overview-jev-error") {
              await expect(dialog).toContainText("Decisions unknown");
              await expect(node).toHaveAccessibleName("Jev, the decision model. Show recent decisions");
              await look(dialog);
              await button(dialog, "Retry").click();
              await expect(node).toHaveAccessibleName("Jev, the decision model: 29 decided today. Show recent decisions");
              if (!await dialog.isVisible()) await node.click();
            }
            if (scenario === "overview-jev-empty") {
              await expect(node).toHaveAccessibleName("Jev, the decision model: 0 decided today. Show recent decisions");
              await expect(dialog).toContainText("No decisions by Jev yet.");
            } else {
              for (const text of ["Where should this go?", "Support/Triage", "0.91", "decided", "Approve this plan?", "0.82", "advice", "Today: 29 decided · 7 advice only · 3 sent to you"]) await expect(dialog).toContainText(text);
            }
            if (scenario !== "overview-jev-error") await look(dialog);
            await page.keyboard.press("Escape");
            await expect(node).toBeFocused();
            if (scenario === "overview-jev-popover") {
              await node.click();
              if (theme === "dark") {
                await button(dialog, "All in Activity →").click();
                await expect(button(page, "Decisions")).toHaveAttribute("aria-pressed", "true");
              } else {
                await button(dialog, "Decision settings →").click();
                await expect(page.locator(".bs-panel-content").getByRole("heading", { name: "Decisions", exact: true })).toBeVisible();
              }
            }
          }
        }
        expect(await calls(page, "decisions")).toEqual([]);
      } else if (scenario.startsWith("activity-")) {
        const feed = page.locator(".activity-feed");
        const pill = button(feed, "Decisions");
        const undo = button(feed, "Undo");
        if (scenario === "activity-jev-off") {
          await expect(feed.locator(".activity-row").first()).toBeVisible();
          await expect(pill).toHaveCount(0);
          await look(feed);
        } else {
          if (scenario === "activity-jev-error") {
            await expect(feed).toContainText("Could not load activity: The event log is locked.");
            await expect(undo).toHaveCount(0);
            await look(feed);
            await button(feed, "Retry").click();
          }
          await expect(pill).toBeVisible();
          if (scenario === "activity-jev-pill") await pill.click();
          const row = feed.locator(".activity-row").filter({ hasText: "Jev routed #43 to Support › Triage · 0.91" });
          await expect(row).toBeVisible();
          await expect(feed).toContainText("Jev advised: approve #53's plan · 0.82");
          await expect(feed).toContainText("Jev said Fix at 0.71, below 0.85");
          if (scenario === "activity-jev-partial") await expect(feed).toContainText("Some projects’ decisions are unavailable.");
          if (scenario === "activity-jev-no-principal") {
            await expect(undo).toHaveCount(0);
            await button(row, "Open Conductor sidebar").click();
            expect(await calls(page, "openConductorPanel")).toHaveLength(1);
          } else if (scenario === "activity-jev-pending" || scenario === "activity-jev-released") {
            await expect(undo).toHaveCount(0);
            await expect(row).not.toContainText("Decision undone.");
            if (scenario === "activity-jev-pending") {
              await button(row, "Refresh").click();
              await expect(row).toContainText("The check has not reopened.");
            } else await expect(row).toContainText("already released dependent work");
          } else {
            await expect(undo).toHaveCount(1);
            if (actions[scenario]) {
              await undo.press("Enter");
              await expect(row).toContainText(actions[scenario]);
              if (scenario === "activity-jev-cleanup") {
                await expect(row).toContainText("workspace-41 · /fixtures/web/stage · Could not remove the stage workspace.");
                await expect(row.getByText(/^Decision undone\./)).toHaveCount(1);
              }
              if (scenario === "activity-jev-undo-refused" || actions[scenario].startsWith("Decision undone")) {
                await expect(undo).toHaveCount(0);
                await expect(row.getByRole("status").filter({ hasText: actions[scenario] })).toBeFocused();
              } else await expect(row).not.toContainText("Decision undone.");
            }
          }
          if (scenario !== "activity-jev-error") await look(feed);
          expect(await calls(page, "undoJevDecision")).toEqual(actions[scenario] ? [{ decisionId: "decision-0", expectedRevision: 7, operationId: expect.stringMatching(/^[\da-f-]{36}$/i) }] : []);
        }
      } else if (scenario.startsWith("digest-")) {
        const digest = page.locator(".digest-view");
        await expect(digest).toContainText("Daily digest");
        if (scenario !== "digest-jev-off") await expect(digest).toContainText("Jev decided 5, you undid 1");
        if (scenario === "digest-jev-only") await expect(digest).toContainText("0 shipped · 0 waiting · 0 escalated");
        await look(digest);
      } else if (scenario.startsWith("ws-")) {
        const fields = page.locator(".wf-edit-fields");
        if (scenario === "ws-jev-settings-error") {
          const alert = page.getByRole("alert").filter({ hasText: "The settings could not be read." });
          await look(alert);
          await expect(fields).toHaveCount(0);
          await noJev(page);
        } else {
          await expect(fields).toBeVisible();
          if (scenario === "ws-jev-off") {
            await expect(page.locator("body")).toContainText("Team lead decides");
            await expect(fields.getByLabel("Decided by")).toHaveValue("rules-then-jev");
          } else {
            await expect(page.getByText("Jev · 0.85", { exact: true }).first()).toBeVisible();
            await expect(page.getByText("Yes or no: Jev (the decision model) or rules pick")).toBeVisible();
            await expect(fields).toContainText("Jev reads the answer");
            if (scenario === "ws-jev-node") {
              await expect(fields.getByLabel("Decided by").locator("option")).toHaveText(["Rules, then Jev", "Team lead"]);
              await expect(fields).toContainText("Sure at 0.85");
            } else {
              await expect(fields.getByLabel("Done when")).toHaveValue("checks-then-jev");
              await expect(fields).toContainText("Decision point: Stage exit · Jev reads the answer · Sure at 0.88");
            }
          }
          await look(fields);
        }
      } else if (scenario.startsWith("command-")) {
        const editor = page.locator(".bs-command-editor");
        const judge = editor.getByRole("combobox", { name: "Pass or fail by" });
        const off = scenario.endsWith("-off");
        await expect(judge.locator("option")).toHaveText(off ? ["Exit code"] : ["Exit code", "Exit code, then Jev", "Jev reads the output"]);
        if (off) {
          await expect(judge).toBeDisabled();
          await expect(editor).toContainText("Exit code decides");
        } else await expect(judge).toBeEnabled();
        if (scenario !== "command-judge-jev-file") {
          await expect(judge).toHaveValue(off ? "exit" : "exit-then-jev");
          await expect(page.getByRole("button", { name: /^Unit tests Terminal/ })).toContainText(off ? "Exit code decides" : "Exit code, then Jev");
        }
        const chip = "timed out · Jev: pass · 0.88";
        const failure = scenario === "command-chip-jev-verdict-error";
        const warning = page.getByRole("status").filter({ hasText: "Could not read command verdict history." });
        if (failure) {
          const section = page.getByRole("region", { name: "Commands", exact: true });
          await expect(warning).toBeVisible();
          await expect(section).not.toContainText("Jev: pass");
          await expect(editor).toContainText("timed out");
          await expect(editor.getByRole("button", { name: /Run now$/ })).toBeEnabled();
          await look(section);
          const name = editor.getByRole("textbox", { name: "Name", exact: true });
          await name.fill("Renamed unit tests");
          await button(warning, "Retry").click();
          await expect(warning).toHaveCount(0);
          await expect(name).toHaveValue("Renamed unit tests");
          await name.fill("Unit tests");
        } else await look(editor);
        if (scenario.includes("chip")) await expect(editor).toContainText(chip);
        if (scenario.includes("chip")) {
          await button(editor, "Development › Tests pass?").click();
          await button(page, "Edit flow").click();
          const inspector = page.locator(".wf-edit-fields");
          if (failure) {
            await expect(warning).toBeVisible();
            await expect(inspector).toContainText("timed out");
            await expect(inspector).not.toContainText("Jev: pass");
            await expect(inspector.getByRole("textbox").first()).toBeEditable();
            await capture(page, inspector, "ws-verdict-error", width, theme);
            await button(page, "Done").click();
            await button(page, "Edit flow").click();
            await expect(warning).toHaveCount(0);
          }
          await expect(inspector).toContainText(chip);
          await expect(inspector).toContainText(off ? "Exit code decides" : "Exit code, then Jev");
          await expect(inspector.getByRole("combobox", { name: "Pass or fail by" })).toHaveCount(0);
        }
      } else if (scenario.startsWith("archive-")) {
        await expect(page.getByRole("heading", { name: "Intake through Orca automations", exact: true })).toBeVisible();
        await page.getByRole("tab", { name: "Decisions and checks" }).click();
        const panel = page.getByRole("tabpanel", { name: "Decisions and checks" });
        await expect(panel).toContainText("Approve plan");
        if (scenario !== "archive-jev-off") {
          await expect(panel).toContainText("Plan check: docs/plan.md");
          await expect(panel).toContainText("who: Jev · 0.62 · unsure");
        }
        await look(panel);
      } else throw new Error(`Uncovered scenario: ${scenario}`);
      expect(errors).toEqual([]);
    });
  }
}

for (const scenario of ["ws-jev-off", "ws-checks-then-jev"] as const) test(`${scenario} preserves stored choices through reviewed one-block save`, async ({ page }) => {
  let proposed: WorkstreamReview | undefined;
  await page.exposeFunction("__requestWorkstreamReview", (review: WorkstreamReview) => { proposed = review; });
  await openBoardPage(page, { scenario, production: true });
  const fields = page.locator(".wf-edit-fields");
  const stage = scenario === "ws-checks-then-jev";
  await fields.getByLabel(stage ? "Stage name" : "Name", { exact: true }).fill("Reviewed block");
  await button(page, "Preview save impact").click();
  await button(page.getByRole("dialog"), "Request save").click();
  await expect(page.getByRole("dialog")).toContainText("Waiting for your confirmation in the Conductor sidebar");
  if (proposed?.command.kind !== "save") throw new Error("Expected a save proposal.");
  const { token, command } = proposed;
  expect(command.flow.blocks.filter(block => block.title === "Reviewed block")).toMatchObject([
    stage ? { id: "build", exit: { by: "checks-then-jev" } } : { id: "pcheck", by: "rules-then-jev" },
  ]);
  await page.evaluate(answer => {
    const host = window as unknown as { __answerFixtureWorkstream(input: typeof answer): void };
    host.__answerFixtureWorkstream(answer);
  }, { token, projectId: command.projectId, approve: true });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator("body")).toContainText("Saved /fixtures/web/.conductor/workstreams/development.flow.json");
  if (!stage) await noJev(page);
});

for (const surface of ["archive", "activity"]) test(`persisted ${surface} through real worker after disconnect`, async ({ page }) => {
  const root = await mkdtemp(join(tmpdir(), "jev-readout-"));
  const file = join(root, "owner.mjs");
  buildSync({ entryPoints: ["dev/jev-owner-host.ts"], outfile: file, platform: "node", format: "esm", bundle: true });
  // Playwright cannot import the worker's JSON dependencies directly. Load the isolated test bundle.
  const worker = await import(pathToFileURL(file).href) as { ownerHost: typeof ownerHost };
  const host = await worker.ownerHost(root, false, "web");
  // The page can still have calls in flight when the assertions finish, and those calls write below root.
  const pending = new Set<Promise<unknown>>();
  let closing = false;
  const tracked = (handler: (name: string, input: unknown) => unknown) => async (name: string, input: unknown) => {
    if (closing) throw new Error("The test host is closing.");
    const call = Promise.resolve().then(() => handler(name, input));
    pending.add(call);
    try { return await call; } finally { pending.delete(call); }
  };
  try {
    await page.exposeFunction("__jevReads", tracked(host.read));
    await page.exposeFunction("__jevOwner", tracked(host.owner));
    if (surface === "archive") {
      const { text } = await host.archiveRun();
      expect(text).toContain("UI check: Pass (by Jev · 0.62 · unsure)");
      expect(text).not.toContain("Other run");
      await openBoardPage(page, { scenario: "archive-jev-history-off", production: true });
      await page.getByRole("button", { name: /Persisted check/ }).first().click();
      await page.getByRole("tab", { name: "Decisions and checks" }).click();
      const panel = page.getByRole("tabpanel", { name: "Decisions and checks" });
      await expect(panel).toContainText("UI check: Pass");
      await expect(panel).toContainText("who: Jev · 0.62 · unsure");
      await expect(panel).toContainText("Owner gate");
      await expect(panel).not.toContainText("Other run");
    } else {
      await openBoardPage(page, { scenario: "activity-jev-history-off", production: true });
      await button(page, "Decisions").click();
      const row = page.locator(".activity-jev").filter({ hasText: "#42" });
      await button(row, "Undo").click();
      const [undo] = await calls(page, "undoJevDecision");
      expect(undo.operationId).toBeTruthy();
      await expect.poll(async () => (await host.item())?.flow?.awaiting?.token).toBe(undo.operationId);
      await expect(button(row, "Undo")).toHaveCount(0);
      expect(await calls(page, "undoJevDecision")).toHaveLength(1);
      expect(host.writes).toEqual([]);
    }
  } finally {
    closing = true;
    await Promise.allSettled(pending);
    host.stop();
    await rm(root, { recursive: true, force: true });
  }
});

for (const [index, width] of BOARD_WIDTHS.entries()) for (const theme of ["light", "dark"] as const) {
  test(`jev-never-connected ${width} ${theme}`, async ({ page }) => {
    const scenario = "jev-never-connected";
    const errors = await openBoardPage(page, { scenario, width, theme, production: true });
    const nav = page.getByRole("navigation", { name: "Factory views" });
    const settled = {
      Overview: "Item states", Inbox: "Pin an agent per role", Approvals: "New approvals show up here",
      Workstreams: "Glowing blocks hold work", Teams: "plan-build", Runs: "Orchestrator confirmed the brief",
      Archive: "Intake through Orca automations", Activity: "Routed a request", Settings: "Review changes",
    };
    await expect(nav.getByRole("button")).toHaveText(Object.keys(settled));
    for (const [tab, marker] of Object.entries(settled)) {
      await button(nav, tab).click();
      await expect(button(nav, tab)).toHaveAttribute("aria-current", "page");
      await expect(page.locator("body")).toContainText(marker);
      await expect(page.getByText(/^Loading/)).toHaveCount(0);
      await noJev(page);
      await expectNoSideScroll(page);
    }
    const sections = page.getByRole("navigation", { name: "Settings sections" });
    const names = await sections.getByRole("button").allTextContents();
    expect(names).toContain("Decisions");
    for (const name of names) {
      if (name === "Decisions") continue;
      await button(sections, name).click();
      await expect(page.locator(".bs-panel-content").getByRole("heading", { name, exact: true }).first()).toBeVisible();
      await expect(page.getByText(/^Loading/)).toHaveCount(0);
      await noJev(page);
      await expectNoSideScroll(page);
    }
    await capture(page, nav, scenario, width, theme);
    await openSidebar(page, { tab: "Overview", width: SIDEBAR_WIDTHS[index], theme, params: { scenario, overview: "board", approvals: "worker:empty", inbox: "board" } });
    const sidebar = { Overview: "Shipped the export fix", Inbox: "Confirm the report export issue",
      Approvals: "New approvals show up here", Runs: "No factory runs yet." };
    for (const [tab, marker] of Object.entries(sidebar)) {
      await page.getByRole("tab", { name: new RegExp(`^${tab}`) }).click();
      await expect(page.getByRole("tabpanel", { name: new RegExp(`^${tab}`) })).toContainText(marker);
      await expect(page.getByText(/^Loading/)).toHaveCount(0);
      await noJev(page);
      await expectNoSideScroll(page);
    }
    expect(errors).toEqual([]);
  });
}
