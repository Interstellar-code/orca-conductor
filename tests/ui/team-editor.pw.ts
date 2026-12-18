import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expectLook, expectNoSideScroll } from "./harness";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { OrcaAdapter } from "../../src/worker/adapter";
import { createBoardApi } from "../../src/worker/board-api";

async function openEditor(page: Page, query = "file=rich") {
  const url = pathToFileURL(resolve("dev/team-harness.html"));
  url.search = query;
  await page.goto(url.href);
  await expect(page.getByRole("textbox", { name: "Name this team" })).toBeVisible();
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

test("read-only files cannot open the wizard", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  await openEditor(page, "file=rich&ro=1");
  await expect(page.getByRole("button", { name: "Edit team" })).toBeDisabled();
  await expectNoSideScroll(page);
});
