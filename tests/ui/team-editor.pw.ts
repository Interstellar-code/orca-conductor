import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { checkLongTesterAgentChange, checkRestoredUiRoles, checkRoleStart, expectChipReason, expectLook, expectNoSideScroll, pickWithIncompleteUsage, reviewSoloTeam } from "./harness";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OrcaAdapter } from "../../src/worker/adapter";
import { createBoardApi } from "../../src/worker/board-api";

const project = (page: Page) => page.getByRole("combobox", { name: "Project", exact: true });
async function openEditor(page: Page, query = "file=rich", selectProject = true) {
  const url = pathToFileURL(resolve("dev/team-harness.html"));
  url.search = query;
  await page.goto(url.href);
  await expect(page.getByRole("textbox", { name: "Name this team" })).toBeVisible();
  if (selectProject) await project(page).selectOption("p1");
}

const lastTeam = (page: Page) => page.evaluate(() => {
  if ("__lastTeam" in window && typeof window.__lastTeam === "function") return window.__lastTeam();
  throw new Error("Missing team editor document harness");
});

for (const scene of ["role-skill-missing", "role-mcp-missing", "role-agent-changed-missing", "role-unknown-scan"] as const) {
  for (const width of [1400, 1100, 800]) for (const theme of ["dark", "light"] as const) test(`${scene} role warning and save at ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    await openEditor(page, `scenario=${scene}&theme=${theme}`);
    await page.getByRole("button", { name: "Edit team" }).click();
    for (let i = 0; i < 3; i++) await page.getByRole("button", { name: /Next/ }).click();
    if (scene === "role-skill-missing") {
      await page.getByRole("button", { name: "Edit the lead" }).click();
      const lead = page.getByRole("dialog", { name: "Edit lead" });
      await expect(lead).toContainText("The lead uses whatever Claude has installed on this Mac. Stage skills reach it through its brief.");
      await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
      const name = `f19-editor-lead-${width}-${theme}`;
      await expect(lead).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
      await expectLook(page, lead, `${name}.png`);
      await page.keyboard.press("Escape");
    }
    await page.getByRole("button", { name: /Next/ }).click();
    await page.getByRole("button", { name: "Edit frontend" }).click();
    const panel = page.getByRole("dialog", { name: "Edit role" });
    const field = panel.locator(".tz-field").filter({ has: page.getByRole("switch", { name: scene === "role-mcp-missing" ? "Assign MCP servers" : "Assign skills" }) });
    const warning = field.locator(".tz-hint-warn");
    if (scene === "role-agent-changed-missing") {
      await expect(warning).toHaveCount(0);
      await panel.getByRole("combobox", { name: "Agent" }).fill("claude");
    }
    if (scene === "role-unknown-scan") {
      await expect(panel.locator(".tz-field .tz-hint-warn")).toHaveCount(0);
    } else {
      await expect(warning).toContainText(scene === "role-mcp-missing" ? "codegraph is turned off for Claude" : "impeccable is not installed on this Mac");
      await expect(warning).toContainText("runs without it");
    }
    await panel.getByRole("textbox", { name: "Instructions" }).fill("Build the edited interface.");
    await expect(panel.getByRole("button", { name: "Apply" })).toBeEnabled();
    await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
    await expectNoSideScroll(page);
    const name = `f19-editor-${scene}-${width}-${theme}`;
    await expect(panel).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
    await expectLook(page, panel, `${name}.png`);
    await panel.getByRole("button", { name: "Apply" }).click();
    await page.getByRole("button", { name: /Next/ }).click();
    await page.getByRole("button", { name: /Next/ }).click();
    await page.getByRole("button", { name: "Save changes" }).click();
    await expect.poll(() => lastTeam(page)).toMatchObject({
      roles: expect.arrayContaining([expect.objectContaining({
        name: "frontend",
        instructions: "Build the edited interface.",
        ...(scene === "role-agent-changed-missing" ? { agent: "claude" } : {}),
        ...(scene === "role-mcp-missing" ? { mcp: { mode: "add", names: ["codegraph"] } } : { skills: { mode: "add", names: ["impeccable"] } }),
      })]),
    });
  });
}

test.describe("F16.3 role fallback", () => {
  const scenes = ["role-fallback", "role-fallback-none", "role-fallback-invalid", "role-fallback-lead-reassign", "role-fallback-settings-error"] as const;
  for (const scene of scenes) {
    for (const width of [1400, 1100, 800]) {
      test(`${scene} at ${width}`, async ({ page }) => {
        await page.clock.setFixedTime(new Date("2026-12-08T17:00:00Z"));
        await page.setViewportSize({ width, height: 1000 });
        await openEditor(page, `scenario=${scene}`);
        await page.getByRole("button", { name: "Edit team" }).click();
        await page.getByLabel("Team name").fill("Web app limits");
        for (let i = 0; i < 4; i++) await page.getByRole("button", { name: /Next/ }).click();
        await page.getByRole("button", { name: "Edit frontend" }).click();
        const panel = page.getByRole("dialog", { name: "Edit role" });
        const fallback = panel.getByLabel("Fallback model");
        const agent = panel.getByRole("combobox", { name: "Agent" });
        await expect(panel.getByText("Opens as")).toBeVisible();
        expect(await panel.getByText("Opens as").evaluate((el) =>
          !!(el.compareDocumentPosition(document.querySelector('[aria-label="Fallback model"]')!) & Node.DOCUMENT_POSITION_FOLLOWING))).toBe(true);
        await expect(fallback.locator('option[value="claude:claude-haiku-5-5"]')).toHaveCount(scene === "role-fallback-invalid" ? 1 : 0);

        if (scene === "role-fallback-none") {
          await expect(fallback).toHaveValue("");
          await expect(fallback.locator('option[value="codex:gpt-5.5-codex"]')).toHaveText("gpt-5.5-codex (off)");
          await fallback.selectOption("codex:gpt-5.5-codex");
          await expect(fallback).toHaveValue("codex:gpt-5.5-codex");
          await fallback.selectOption("");
          await agent.fill("gemini");
          await panel.getByRole("combobox", { name: "Model", exact: true }).fill("gemini-2.5-pro");
        } else if (scene === "role-fallback-invalid") {
          await agent.fill("codex");
          await expect(panel.getByRole("status")).toContainText("Fallback cleared: the role now uses that model.");
          await expect(fallback).toHaveValue("");
          await expect(fallback.locator('option[value="codex:gpt-5.5-codex"]')).toHaveCount(0);
        } else if (scene === "role-fallback") {
          await expect(fallback).toHaveValue("codex:gpt-5.5-codex");
          await fallback.selectOption("claude:claude-sonnet-5-5");
          await agent.fill("gemini");
          await expect(fallback).toHaveValue("claude:claude-sonnet-5-5");
          await panel.getByRole("combobox", { name: "Model", exact: true }).fill("gemini-2.5-pro");
        } else {
          await expect(fallback).toHaveValue("codex:gpt-5.5-codex");
          if (scene === "role-fallback-lead-reassign") {
            await fallback.selectOption("");
            await expect(fallback.locator('option[value="codex:gpt-5.5-codex"]')).toHaveText("gpt-5.5-codex (off)");
            await fallback.selectOption("codex:gpt-5.5-codex");
          }
        }

        if (scene === "role-fallback-lead-reassign") {
          await expect(panel).toContainText("The lead will reassign its open tasks after the member stops.");
        } else if (scene === "role-fallback-settings-error") {
          await expect(panel).toContainText("The factory's member limit policy could not be read.");
        } else {
          await expect(panel).toContainText("then the chain in Settings › Agents. Its open tasks go with it.");
        }
        await panel.getByLabel("Name", { exact: true }).focus();
        await expect(agent).toHaveAttribute("aria-expanded", "false");
        await expectNoSideScroll(page);
        const name = `f163-editor-${scene}-${width}`;
        await expect(panel).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
        await expectLook(page, panel, `${name}.png`);

        if (scene === "role-fallback-lead-reassign" || scene === "role-fallback-settings-error") {
          await expect(fallback).toBeEnabled();
          return;
        }
        await panel.getByRole("button", { name: "Apply" }).click();
        await page.getByRole("button", { name: /Next/ }).click();
        await page.getByRole("button", { name: /Next/ }).click();
        const review = page.locator(".tz-sec").filter({ has: page.getByRole("heading", { name: "Review", exact: true }) });
        if (scene === "role-fallback-none" || scene === "role-fallback-invalid") {
          await expect(review).not.toContainText("fallback ");
        } else {
          await expect(review).toContainText("fallback Sonnet 5.5");
        }
        await page.getByRole("button", { name: "Save changes" }).click();
        const savedRole = async () => {
          const team = await lastTeam(page) as { roles: { name: string; fallback?: { agent: string; model: string } }[] } | null;
          return team?.roles.find((role) => role.name === "frontend");
        };
        if (scene === "role-fallback-none" || scene === "role-fallback-invalid") {
          await expect.poll(savedRole).toBeDefined();
          expect(await savedRole()).not.toHaveProperty("fallback");
        } else {
          await expect.poll(savedRole).toMatchObject({ fallback: { agent: "claude", model: "claude-sonnet-5-5" } });
        }
      });
    }
  }
});

test("wizard saves an explicit edit without losing unknown fields", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByLabel("Team name").fill("Release crew");
  await expect(page.getByRole("list", { name: "Team setup steps" }).getByRole("button", { name: /Name.*changed/ })).toBeVisible();
  expect(await lastTeam(page)).toBeNull();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => lastTeam(page)).toMatchObject({ name: "Release crew", x_note: "unknown fields are kept" });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Name this team" })).toHaveValue("Web app");
  await page.getByRole("button", { name: /^Save the file/ }).click();
  await expect.poll(() => lastTeam(page)).toMatchObject({ name: "Web app", x_note: "unknown fields are kept" });
});

test("the rich team page retains visual coverage", async ({ page }) => {
  await openEditor(page);
  await expect(page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Fixed roles 3" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Candidates 2" })).toBeVisible();
  await expect(page.getByRole("main")).toMatchAriaSnapshot({ name: "team-editor-rich.aria.yml" });
  await expectLook(page, page.locator(".te-page"), "team-editor-rich.png");
  await page.setViewportSize({ width: 480, height: 900 });
  await expectNoSideScroll(page);
});

test("the empty team page retains visual coverage", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  await openEditor(page, "file=empty");
  await expect(page.getByRole("button", { name: "Edit team" })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "Fixed roles 0" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Candidate pool 0" })).toBeVisible();
  await expect(page.getByRole("main")).toMatchAriaSnapshot({ name: "team-editor-empty.aria.yml" });
  await expectLook(page, page.locator(".te-page"), "team-editor-empty.png");
  await expectNoSideScroll(page);
});

test("the read-only team page retains visual coverage", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  await openEditor(page, "file=rich&ro=1");
  await expect(page.getByText(/Orca opened this file read-only/)).toBeVisible();
  await expect(page.getByRole("banner")).toMatchAriaSnapshot({ name: "team-editor-read-only.aria.yml" });
  await expectLook(page, page.locator(".te-page"), "team-editor-read-only.png");
  await expectNoSideScroll(page);
});

test("a pending save disables edits and navigation", async ({ page }) => {
  await openEditor(page, "file=rich&holdsave=1");
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByLabel("Team name").fill("Release crew");
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByLabel("Goal", { exact: true }).fill("Ship it.");
  await expect(page.getByRole("list", { name: "Team setup steps" }).getByRole("button", { name: /Name.*changed/ })).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect(page.getByLabel("Goal", { exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: /Next/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await page.evaluate(() => {
    if ("__finishSave" in window && typeof window.__finishSave === "function") window.__finishSave();
    else throw new Error("Missing held save");
  });
  await expect.poll(() => lastTeam(page)).toMatchObject({ name: "Release crew" });
});

test("candidate guidance and template remain available", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  for (let i = 0; i < 5; i++) await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: "Edit scout" }).click();
  const panel = page.getByRole("dialog", { name: "Edit candidate" });
  await expect(panel.getByText(/Empty:.*from its model/)).toBeVisible();
  await panel.getByRole("button", { name: "Use the template" }).click();
  await expect(panel.getByLabel("When to add it")).toHaveValue(/Good at/);
});

test("wizard discard keeps the document unchanged", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByLabel("Team name").fill("Discard me");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("alert").getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("textbox", { name: "Name this team" })).toHaveValue("Web app");
  expect(await lastTeam(page)).toBeNull();
});

test("outside changes cannot be overwritten by a stale wizard", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByLabel("Team name").fill("Local draft");
  await page.evaluate(() => {
    if ("__outside" in window && typeof window.__outside === "function") window.__outside(JSON.stringify({ version: 1, name: "Outside", mode: "none", lead: { agent: "claude" }, roles: [], candidates: [] }));
  });
  await expect(page.getByText(/changed outside/i)).toBeVisible();
  await page.getByRole("button", { name: "Load the new file" }).click();
  await expect(page.getByRole("textbox", { name: "Name this team" })).toHaveValue("Outside");
  expect(await lastTeam(page)).toBeNull();
});

test("validation prevents saving a removed goal", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByLabel("Goal", { exact: true }).fill("");
  await expect(page.getByRole("button", { name: /Next/ })).toBeDisabled();
  await page.keyboard.press("Control+s");
  expect(await lastTeam(page)).toBeNull();
});

test("broken files are not rewritten when opened", async ({ page }) => {
  const url = pathToFileURL(resolve("dev/team-harness.html"));
  url.search = "file=broken";
  await page.goto(url.href);
  await expect(page.getByRole("button", { name: "Edit team" })).toHaveCount(0);
  expect(await lastTeam(page)).toBeNull();
});

test("role panel preserves capabilities and start dependencies in the saved document", async ({ page }) => {
  await openEditor(page, "file=rich&catalogue=mcp");
  await page.getByRole("button", { name: "Edit team" }).click();
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: "Edit frontend" }).click();
  const panel = page.getByRole("dialog", { name: "Edit role" });
  await panel.getByRole("switch", { name: "Assign skills" }).click();
  await panel.getByLabel("Skill name").fill("codegraph");
  await panel.getByRole("button", { name: "Add skill", exact: true }).click();
  await panel.getByRole("switch", { name: "Assign MCP servers" }).click();
  await panel.getByRole("combobox", { name: "+ MCP server", exact: true }).selectOption("codegraph");
  await panel.getByRole("radiogroup", { name: "Starts when" }).getByRole("button", { name: "After another role" }).click();
  await panel.getByRole("button", { name: "backend" }).click();
  await panel.getByRole("button", { name: "Apply" }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => lastTeam(page)).toMatchObject({
    version: 2,
    roles: expect.arrayContaining([expect.objectContaining({ name: "frontend", skills: { mode: "add", names: ["codegraph"] }, mcp: { mode: "add", names: ["codegraph"] }, start: { kind: "after", roles: ["backend"], result: "done" } })]),
  });
});

test("a removed role's stale dependency can be cleared", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  const next = page.getByRole("button", { name: /Next/ });
  for (let i = 0; i < 4; i++) await next.click();
  await page.getByRole("button", { name: "Edit frontend" }).click();
  const panel = page.getByRole("dialog", { name: "Edit role" });
  await panel.getByRole("button", { name: "After another role" }).click();
  await panel.getByRole("button", { name: "backend", exact: true }).click();
  await panel.getByRole("button", { name: "reviewer", exact: true }).click();
  await panel.getByRole("button", { name: "Apply" }).click();
  await next.click();
  await next.click();
  await page.getByRole("button", { name: /Edit Fixed roles/ }).click();
  await page.getByRole("button", { name: "Edit backend" }).click();
  await panel.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("frontend waits for backend, which is not a role in this team.")).toBeVisible();
  await page.getByRole("button", { name: "Edit frontend" }).click();
  const stale = panel.locator(".tz-chip").filter({ hasText: "backend: not a role" });
  await expect(stale).toBeVisible();
  await stale.getByRole("button", { name: "Remove dependency backend" }).click();
  await expect(stale).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "reviewer", exact: true })).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: "Apply" }).click();
  await next.click();
  await next.click();
  await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
  await expect(page.getByText("frontend waits for backend, which is not a role in this team.")).toHaveCount(0);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => lastTeam(page)).toMatchObject({ roles: expect.arrayContaining([
    expect.objectContaining({ name: "frontend", start: { kind: "after", roles: ["reviewer"], result: "done" } }),
  ]) });
});

async function pickerWorker(page: Page, options: { refuse?: boolean; unavailable?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), "conductor-picker-"));
  const opened: { workspaceId: string; path?: string }[] = [];
  const adapter = {
    orca: { host: { call: async (method: string, input: { workspaceId: string }) => {
      if (method === "project.list") return { projects: options.unavailable ? [] : [{ id: "p1", name: "proj", path: root, hostId: "local" }] };
      if (method !== "workspace.open") throw new Error(`Unexpected host call: ${method}`);
      if (options.refuse) throw new Error("Workspace refused");
      opened.push({ workspaceId: input.workspaceId });
      return { opened: true };
    } } },
    focusedWorkspace: async () => ({ workspaceId: "feature" }),
    listWorkspaces: async () => [
      { id: "root", projectId: "p1", path: root, hostId: "local" },
      { id: "feature", projectId: "p1", path: join(root, "worktree"), hostId: "local" },
    ],
    openFile: async (workspaceId: string, path: string) => { opened.push({ workspaceId, path }); },
  } as unknown as OrcaAdapter;
  const api = createBoardApi({ adapter, changed: () => undefined });
  await page.exposeFunction("__openBoardWorker", (input: Parameters<typeof api.openBoard>[0]) => api.openBoard(input));
  return { root, opened, api };
}

for (const scenario of ["role-start-jev", "role-start-jev-off"]) for (const width of [1400, 1100, 800]) for (const theme of ["light", "dark"]) {
  test(`standalone ${scenario} ${width} ${theme}`, async ({ page }) => {
    await page.setViewportSize({ width, height: 1000 });
    const panel = await standalonePicker(page, `${scenario}&theme=${theme}`);
    const start = await checkRoleStart(page, panel, scenario, "editor", width, theme);
    await expect.poll(() => lastTeam(page)).toMatchObject({
      roles: expect.arrayContaining([expect.objectContaining({ name: "frontend", start })]),
    });
  });
}

async function standalonePicker(page: Page, scenario = "picker-links-role-start") {
  await openEditor(page, `scenario=${scenario}`);
  await page.getByRole("button", { name: "Edit team" }).click();
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: "Edit frontend" }).click();
  return page.getByRole("dialog", { name: "Edit role" });
}

test("F20 picker standalone opens the root board and keeps unapplied wizard edits", async ({ page }) => {
  const worker = await pickerWorker(page);
  try {
    const panel = await standalonePicker(page);
    await panel.getByLabel("Name", { exact: true }).fill("frontend draft");
    await expect(panel).toContainText("Last run: passed · exit 0 · 9s");
    await panel.getByRole("link", { name: "Manage in Settings →" }).click();
    await expect.poll(() => worker.opened).toEqual([
      { workspaceId: "root" }, { workspaceId: "root", path: ".conductor/runs/factory.factory-board.json" },
    ]);
    expect(await worker.api.boardRoute({ projectId: "p1" })).toEqual({ tab: "settings", section: "commands", command: "unit" });
    await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("frontend draft");
    await expect(page.getByRole("button", { name: /Back to (Teams|Workstreams)/ })).toHaveCount(0);
    expect(await lastTeam(page)).toBeNull();
  } finally { await rm(worker.root, { recursive: true, force: true }); }
});

for (const kind of ["failure", "unavailable"] as const) test(`F20 picker standalone reports ${kind} without losing edits`, async ({ page }) => {
  const worker = await pickerWorker(page, { refuse: kind === "failure", unavailable: kind === "unavailable" });
  try {
    const panel = await standalonePicker(page);
    await panel.getByLabel("Name", { exact: true }).fill("pending role");
    await panel.getByRole("link", { name: "+ New command in Settings…" }).click();
    await expect(panel.getByRole("alert")).toContainText(kind === "failure" ? "Workspace refused" : "No Orca project");
    await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("pending role");
    expect(worker.opened).toEqual([]);
    expect(await worker.api.boardRoute({ projectId: "p1" })).toBeNull();
  } finally { await rm(worker.root, { recursive: true, force: true }); }
});

for (const width of [800, 480]) for (const theme of ["dark", "light"] as const) test(`F20 picker standalone role at ${width} ${theme}`, async ({ page }) => {
  await page.setViewportSize({ width, height: 1000 });
  await openEditor(page, `scenario=picker-links-role-start&theme=${theme}`);
  await page.getByRole("button", { name: "Edit team" }).click();
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: "Edit frontend" }).click();
  const panel = page.getByRole("dialog", { name: "Edit role" });
  await expect(panel).toContainText("Last run: passed · exit 0 · 9s");
  await expect(panel.getByRole("link", { name: "+ New command in Settings…" })).toBeVisible();
  const name = `f20-picker-standalone-${width}-${theme}`;
  await expect(panel).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
  await expectLook(page, panel, `${name}.png`);
  await expectNoSideScroll(page);
});

const scopedCalls = (page: Page) => page.evaluate(() => {
  if (!("__calls" in window) || !Array.isArray(window.__calls)) throw new Error("Missing editor request log");
  return window.__calls.filter(({ name }) => ["api.uitest", "api.commands", "api.factorySettings", "api.openBoard"].includes(name));
});
const uiEdit = (page: Page) => page.getByRole("button", { name: /Edit UI testing/ });
const uiRole = (page: Page) => page.getByRole("dialog", { name: "Edit role" });
const uiButton = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
async function openRole(page: Page, name = "tester") {
  await page.locator(".tz-steps").getByRole("button", { name: /Fixed roles/ }).click();
  await uiButton(page, `Edit ${name}`).click();
  await expect(uiRole(page)).toBeVisible();
}

for (const theme of ["dark", "light"] as const) {
  for (const scene of ["page-ui-project", "page-ui-project-none", "page-ui-project-error"]) {
    test(`editor ${scene} ${theme}`, async ({ page }) => {
      await openEditor(page, `scenario=${scene}&theme=${theme}`, false);
      const group = page.getByRole("group", { name: "Project", exact: true });
      if (scene.endsWith("error")) await expect(group).toContainText("Projects could not be read.");
      else if (scene.endsWith("none")) await expect(group).toContainText("No local projects are available.");
      else await expect(project(page)).toHaveValue("");
      for (const width of [1400, 1100, 800]) {
        await page.setViewportSize({ width, height: 900 });
        const name = `editor-${scene}-${width}-${theme}`;
        await expect(group).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
        await expectLook(page, group, `${name}.png`);
        await expectNoSideScroll(page);
      }
      await expect(page.locator(".te-ui-summary")).toContainText("Choose a project");
      expect(await scopedCalls(page)).toEqual([]);
      if (scene.endsWith("error")) {
        await uiButton(page, "Retry").click();
        await expect(project(page)).toHaveValue("");
        await project(page).selectOption("p1");
        await expect(page.locator(".te-ui-summary")).toContainText("http://localhost:3000");
      } else {
        await uiEdit(page).click();
        await expect(page.locator(".tz-body")).toContainText("Choose a project");
        await openRole(page);
        await expect(uiRole(page)).toContainText("The factory's member limit policy could not be read.");
        await expect(uiRole(page).getByRole("link")).toHaveCount(0);
        expect(await scopedCalls(page)).toEqual([]);
      }
    });
  }

  for (const scene of ["role-ui-off", "role-ui-suggested", "role-ui-on", "role-ui-on-empty", "role-ui-added-caps", "role-ui-agent-change", "role-ui-long",
    "wizard-ui-step", "wizard-ui-step-added", "wizard-ui-step-gone", "wizard-ui-no-tester", "wizard-ui-none", "page-ui", "page-ui-problem", "page-ui-warning", "page-ui-error", "page-ui-none"]) {
    test(`editor ${scene} ${theme}`, async ({ page }) => {
      const role = scene.startsWith("role-");
      const summary = page.locator(".te-ui-summary");
      const panel = uiRole(page);
      const toggle = panel.getByRole("switch", { name: "UI testing" });
      await openEditor(page, `scenario=${scene}&theme=${theme}`);
      if (scene === "page-ui-error") await expect(summary.getByRole("alert").filter({ hasText: "UI testers could not be read." })).toContainClass("tz-hint-warn");
      else if (await summary.count()) await expect(summary).toContainText("http://localhost:3000");
      if (scene === "role-ui-added-caps") {
        await expect(page.getByText(/Added by UI testing/)).toHaveCount(2);
        await expect(page.locator(".tz-chip-skill")).toContainText("webapp-testing");
        await expect(page.locator(".tz-chip-mcp")).toContainText("playwright");
      }
      if (scene === "wizard-ui-step-added" || scene === "wizard-ui-step-gone") {
        await page.clock.install({ time: new Date("2026-12-08T16:59:00Z") });
        await page.clock.pauseAt(new Date("2026-12-08T17:00:00Z"));
      }
      if (role || scene === "wizard-ui-step-added") {
        await uiButton(page, "Edit team").click();
        await openRole(page, scene === "role-ui-off" ? "builder" : "tester");
        if (scene === "wizard-ui-step-added") await page.clock.runFor(250);
        await expect(panel).toContainText("The lead will reassign");
        if (scene === "wizard-ui-step-added") {
          await toggle.click(); await uiButton(page, "Apply").click();
          await expect(page.getByText(/step UI testing was added/)).toBeVisible();
        } else {
          await expect(toggle).toHaveAttribute("aria-checked", String(!["role-ui-off", "role-ui-suggested"].includes(scene)));
          if (scene === "role-ui-suggested") await expect(panel).toContainText("Suggested for tester");
          if (scene === "role-ui-on-empty") await expect(panel).toContainText("no UI tester yet");
          if (scene === "role-ui-on") {
            await toggle.click(); await toggle.click();
            await expect(panel).toContainText("Needs Accessibility and Screen Recording permission");
          }
          if (scene === "role-ui-added-caps") {
            await expect(panel.getByText(/Added by UI testing/)).toHaveCount(2);
            await panel.getByRole("switch", { name: "Assign skills" }).click();
            await panel.getByRole("tab", { name: "Only these" }).click();
            await expect(panel.locator(".tz-chip-skill")).toHaveText("webapp-testing");
            await expect(panel.locator(".tz-chip-mcp")).toHaveText("playwright");
          }
          if (scene === "role-ui-agent-change") {
            const agent = panel.getByRole("combobox", { name: "Agent" });
            await agent.fill("codex"); await agent.press("Enter"); await agent.blur();
            await expect(panel).toContainText("UI testers to change: webapp-testing is not for Codex.");
            await expect(panel.locator(".te-chip.tz-chip-bad")).toContainText("not for Codex");
          }
        }
      } else if (scene === "wizard-ui-none") {
        await reviewSoloTeam(page);
      } else if (scene === "page-ui-none") {
        await expect(summary).toHaveCount(0);
        await expect(page.locator("#te-collab")).toContainText("The mode is None: the lead works alone");
        await expect(page.getByText("qa-missing has UI testing on but no UI tester.")).toHaveCount(0);
      } else if (scene.startsWith("wizard-")) {
        await uiEdit(page).click();
        await expect(page.locator(".tz-body")).toContainText("started with Start web app");
        await expect(page.locator(".tz-body")).toContainText("Opens Settings › UI testing on the factory board.");
        if (scene === "wizard-ui-step-gone") {
          await uiButton(page, "Turn UI testing off").click();
          await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeFocused();
          await expect(page.getByText(/No role has UI testing/)).toBeVisible();
          await expect(page.locator(".tz-steps")).not.toContainText("UI testing");
        } else if (scene === "wizard-ui-no-tester") {
          await expect(uiButton(page, "Next →")).toBeDisabled();
          await expect(page.getByText("Pick a UI tester for tester.")).toBeVisible();
        }
      } else {
        await expect(summary.getByRole("heading")).toHaveText("UI testing · 1");
        const blocked = scene === "page-ui-problem";
        for (const action of [/^Start a session/, /^Save the file/]) {
          if (blocked) await expect(uiButton(page, action)).toBeDisabled();
          else await expect(uiButton(page, action)).toBeEnabled();
        }
        if (blocked) await expect(summary).toContainText("tester has UI testing on but no UI tester.");
        if (scene === "page-ui-warning") await expect(summary).toContainText("missing-browser is not offered");
      }
      const target = role ? panel : scene.startsWith("wizard-") ? page.locator(".tz-wizard") : scene === "page-ui-none" ? page.locator("#te-collab") : summary;
      await expect(target).not.toContainText(/\bUbuntu\b|\bJev\b|evidence captured/i);
      for (const width of role ? [1400, 1100, 800, 420, 360] : [1400, 1100, 800]) {
        await page.setViewportSize({ width, height: 1200 });
        if (scene === "role-ui-long") {
          const chip = panel.locator(".tz-ui-added");
          await expect(chip).toHaveAttribute("title", /webapp-(integration-){6}/);
          await expect(chip.locator("span").first()).toHaveCSS("text-overflow", "ellipsis");
          await expectChipReason(chip, "· not found by Orca");
        }
        const name = `editor-${scene}-${width}-${theme}`;
        await expectNoSideScroll(page);
        await expect(target).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
        await expectLook(page, target, `${name}.png`);
      }
      if (scene === "role-ui-long") await checkLongTesterAgentChange(panel);
      if (scene === "wizard-ui-none") {
        await uiButton(page, "Save changes").click();
        await expect.poll(() => lastTeam(page)).toMatchObject({ mode: "none", roles: expect.arrayContaining([
          expect.objectContaining({ name: "tester", ui: { on: true, testers: ["orca-browser", "orca-computer", "webapp-testing"] } }),
          expect.objectContaining({ name: "qa-missing", ui: { on: true, testers: [] } }),
        ]) });
        await expect(summary).toHaveCount(0);
        await checkRestoredUiRoles(page);
      }
      if (scene === "wizard-ui-step") {
        await uiButton(page, "webapp-testing").click();
        await expect(uiButton(page, "playwright")).toBeDisabled();
        await uiButton(page, "Next →").click(); await uiButton(page, "Save changes").click();
        await expect.poll(() => lastTeam(page)).toMatchObject({ roles: expect.arrayContaining([expect.objectContaining({
          name: "tester", ui: { on: true, testers: ["orca-browser", "orca-computer", "webapp-testing"] },
        })]) });
      }
      if (scene === "page-ui-error") {
        await uiEdit(page).click();
        await expect(page.locator(".tz-body").getByRole("alert").filter({ hasText: "UI testers could not be read." })).toContainClass("tz-hint-warn");
        await expect(page.locator(".tz-body .te-chip")).toHaveText(["Orca browser", "Orca computer use"]);
      }
    });
  }
}

test("editor project is pinned across focus changes; deliberate changes refresh testers, Commands and fallback", async ({ page }) => {
  const worker = await pickerWorker(page);
  try {
    await openEditor(page, "scenario=page-ui-project&holdProject=1", false);
    await expect(project(page)).toHaveValue("");
    expect(await scopedCalls(page)).toEqual([]);
    await project(page).selectOption("p1");
    await expect(page.locator(".te-ui-summary")).toContainText("http://localhost:3000");
    await expect(page.getByText(/Last run: passed/)).toBeVisible();
    await uiEdit(page).click();
    await uiButton(page, "webapp-testing").click();
    await page.evaluate(() => {
      if ("__focusWebApp" in window && typeof window.__focusWebApp === "function") window.__focusWebApp();
    });
    await expect.poll(async () => (await scopedCalls(page)).filter(call => call.name === "api.uitest").length).toBeGreaterThan(1);
    await expect(project(page)).toHaveValue("p1");
    await expect(uiButton(page, "webapp-testing")).toHaveAttribute("aria-pressed", "true");
    await uiButton(page, "Settings › UI testing →").click();
    await expect.poll(() => worker.opened.length).toBe(2);
    expect(await worker.api.boardRoute({ projectId: "p1" })).toEqual({ tab: "settings", section: "uitest" });
    await openRole(page);
    await expect(uiRole(page)).toContainText("The lead will reassign");
    await expect(uiRole(page)).toContainText("Last run: passed");
    await page.keyboard.press("Escape");
    const prior = await scopedCalls(page);
    expect(prior.every(call => call.input.projectId === "p1")).toBe(true);
    await page.locator(".tz-steps").getByRole("button", { name: /UI testing/ }).click();
    await project(page).selectOption("p2");
    await page.waitForFunction(() => "__releaseProject" in window);
    await expect(page.locator(".tz-body")).toContainText("Loading UI testers");
    await expect(page.locator(".tz-body")).not.toContainText("http://localhost:3000");
    await expect(uiButton(page, "webapp-testing")).toHaveCount(0);
    await expect(page.locator(".tz-body .te-chip")).toHaveText(["Orca browser", "Orca computer use", "webapp-testing"]);
    await page.evaluate(() => {
      if ("__releaseProject" in window && typeof window.__releaseProject === "function") window.__releaseProject();
    });
    await expect(page.locator(".tz-body")).toContainText("https://web-app.example");
    await expect(uiButton(page, "webapp-testing")).toHaveCount(0);
    await expect(uiButton(page, "Remove webapp-testing")).toBeVisible();
    await openRole(page);
    await expect(uiRole(page)).toContainText("The factory's member limit policy could not be read.");
    await expect(uiRole(page)).toContainText("/Users/me/code/web-app");
    await expect(uiRole(page)).not.toContainText("Last run: passed");
    const after = (await scopedCalls(page)).slice(prior.length);
    expect(after.map(call => call.name)).toEqual(expect.arrayContaining(["api.uitest", "api.commands", "api.factorySettings"]));
    expect(after.every(call => call.input.projectId === "p2")).toBe(true);
    expect(await lastTeam(page)).toBeNull();
  } finally { await rm(worker.root, { recursive: true, force: true }); }
});

test("standalone uitest-usage-incomplete still allows picking and saving a UI tester", async ({ page }) => {
  await openEditor(page, "scenario=uitest-usage-incomplete");
  await pickWithIncompleteUsage(page);
  await page.locator(".tz-steps").getByRole("button", { name: /Review/ }).click();
  await uiButton(page, "Save changes").click();
  await expect.poll(() => lastTeam(page)).toMatchObject({ roles: expect.arrayContaining([
    expect.objectContaining({ name: "tester", ui: { on: true, testers: ["orca-browser", "orca-computer", "webapp-testing"] } }),
  ]) });
  await uiEdit(page).click();
  await expect(uiButton(page, "webapp-testing")).toHaveAttribute("aria-pressed", "true");
});

test("standalone off keeps picks until Save, then clears them from the document and next edit", async ({ page }) => {
  await openEditor(page, "scenario=role-ui-on");
  await uiEdit(page).click();
  await uiButton(page, "Turn UI testing off").click();
  await openRole(page);
  const toggle = uiRole(page).getByRole("switch", { name: "UI testing" });
  await toggle.click();
  await expect(uiRole(page).locator(".tz-field").filter({ has: page.getByRole("switch", { name: "UI testing" }) }).locator(".te-chip")).toHaveText(["Orca browser", "Orca computer use"]);
  await toggle.click();
  await page.keyboard.press("Escape");
  await page.locator(".tz-steps").getByRole("button", { name: /Review/ }).click();
  await uiButton(page, "Save changes").click();
  await expect(uiButton(page, "Edit team")).toBeVisible();
  const saved = await lastTeam(page);
  expect(saved).toMatchObject({ roles: expect.arrayContaining([expect.objectContaining({ name: "tester" })]) });
  expect(saved.roles[0]).not.toHaveProperty("ui");
  await uiButton(page, "Edit team").click();
  await openRole(page);
  await toggle.click();
  await expect(uiRole(page)).toContainText("no UI tester yet");
});

test("standalone command read refusal keeps the command id and the selected project", async ({ page }) => {
  const panel = await standalonePicker(page, "picker-project-unavailable");
  await expect(panel).toContainText("Select a local project first.");
  await expect(panel.getByRole("link")).toHaveCount(0);
  await expect(panel.getByRole("textbox", { name: "Command", exact: true })).toHaveValue("unit");
  await expect(project(page)).toHaveValue("p1");
  expect(await lastTeam(page)).toBeNull();
});

test("read-only files cannot open the wizard", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  await openEditor(page, "file=rich&ro=1");
  await expect(page.getByRole("button", { name: "Edit team" })).toBeDisabled();
  await expectNoSideScroll(page);
});
