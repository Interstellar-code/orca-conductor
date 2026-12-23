import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { saveBoardTeamFile } from "../../src/worker/team-board-files";
import { parseTeam } from "../../src/shared/team";
import { BOARD_WIDTHS, openBoardPage } from "./board-harness";
import { checkRoleStart, expectLook, expectNoSideScroll } from "./harness";

async function boardPicker(page: Page, width = 1400, theme: "dark" | "light" = "dark",
  scenario: "picker-links-role-start" | "role-start-jev" | "role-start-jev-off" = "picker-links-role-start") {
  const errors = await openBoardPage(page, { scenario, tab: "teams", production: true, width, theme });
  await page.getByRole("button", { name: /plan-build.*Build/ }).click();
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByLabel("Team name").fill("Build draft");
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: "Next →" }).click();
  await page.getByRole("button", { name: "Edit builder" }).click();
  return { panel: page.getByRole("dialog", { name: "Edit role" }), errors };
}

for (const scenario of ["role-start-jev", "role-start-jev-off"] as const)
for (const width of BOARD_WIDTHS) for (const theme of ["dark", "light"] as const) {
  test(`wizard ${scenario} ${width} ${theme}`, async ({ page }) => {
    const { panel, errors } = await boardPicker(page, width, theme, scenario);
    const start = await checkRoleStart(page, panel, scenario, "wizard", width, theme);
    await expect.poll(() => page.evaluate(() => {
      const fixture = window as unknown as { __boardRequests: { name: string; input: { text: string } }[] };
      return fixture.__boardRequests.filter(r => r.name === "api.boardTeamSave").map(r => JSON.parse(r.input.text));
    })).toMatchObject([{ roles: expect.arrayContaining([expect.objectContaining({ name: "builder", start })]) }]);
    expect(errors).toEqual([]);
  });
}

for (const width of BOARD_WIDTHS) for (const theme of ["dark", "light"] as const) test(`F20 picker Board wizard round trip ${width} ${theme}`, async ({ page }) => {
  const { panel, errors } = await boardPicker(page, width, theme);
  await panel.getByLabel("Name", { exact: true }).fill("builder draft");
  const last = panel.getByText("Last run: passed · exit 0 · 9s", { exact: true });
  const create = panel.getByRole("link", { name: /New command in Settings/ });
  const link = panel.getByRole("link", { name: "Manage in Settings →" });
  // The dialog body scrolls independently; capture the controls without clipping them.
  const picker = last.locator("..");
  await picker.evaluate(node => node.scrollIntoView({ block: "center" }));
  await expect(last).toBeInViewport({ ratio: 1 });
  await expect(create).toBeInViewport({ ratio: 1 });
  await expect(link).toBeInViewport({ ratio: 1 });
  const name = `f20-picker-board-${width}-${theme}`;
  await expect(panel).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
  await expectLook(page, picker, `${name}.png`);
  await expectNoSideScroll(page);
  await link.click();
  await expect(page.getByRole("button", { name: "Back to Teams" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Commands", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Back to Teams" }).click();
  await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("builder draft");
  await expect(panel.getByRole("link", { name: "Manage in Settings →" })).toBeFocused();
  await expect(page.getByRole("button", { name: "Back to Teams" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Apply" }).click();
  await expect(page.getByRole("heading", { name: "Fixed roles", exact: true })).toBeVisible();
  await expect(page.getByText("unsaved changes", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: /^Name/ }).click();
  await expect(page.getByLabel("Team name")).toHaveValue("Build draft");
  expect(errors).toEqual([]);
});

test("F20 picker guards abandoning a suspended dirty team and prevents cross-project restore", async ({ page }) => {
  const { panel } = await boardPicker(page);
  await panel.getByLabel("Name", { exact: true }).fill("unapplied builder");
  await panel.getByRole("link", { name: "+ New command in Settings…" }).click();
  await page.getByRole("tab", { name: "All projects" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Discard your changes to this team?");
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByRole("button", { name: "Back to Teams" })).toBeVisible();
  await page.getByRole("tab", { name: "All projects" }).click();
  await dialog.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByRole("button", { name: "Back to Teams" })).toHaveCount(0);
  await page.getByRole("button", { name: "Teams", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Edit role" })).toHaveCount(0);
  await expect(page.getByText("unapplied builder", { exact: true })).toHaveCount(0);
});

test("F20 picker preserves edited candidates alongside an unapplied role", async ({ page }) => {
  const { panel } = await boardPicker(page);
  await panel.getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByRole("button", { name: "+ Add candidate" }).click();
  const candidate = page.getByRole("dialog", { name: "Edit candidate" });
  await candidate.getByRole("textbox").first().fill("candidate draft");
  await candidate.getByRole("button", { name: "Apply" }).click();
  await page.getByRole("button", { name: /Fixed roles/ }).click();
  await page.getByRole("button", { name: "Edit builder" }).click();
  await panel.getByLabel("Name", { exact: true }).fill("role pending");
  await panel.getByRole("link", { name: "+ New command in Settings…" }).click();
  await page.getByRole("button", { name: "Back to Teams" }).click();
  await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("role pending");
  await panel.getByRole("button", { name: "Apply" }).click();
  await page.getByRole("button", { name: "Next →" }).click();
  await expect(page.getByRole("button", { name: "Edit candidate draft" })).toBeVisible();
});

for (const width of BOARD_WIDTHS) for (const theme of ["dark", "light"] as const) {
  test(`F20 picker links are omitted when Commands is unavailable at ${width} ${theme}`, async ({ page }) => {
    const errors = await openBoardPage(page, { scenario: "picker-links-hidden", tab: "workstreams", production: true, width, theme });
    const inspector = page.getByRole("complementary", { name: "Tests pass?" });
    await expect(inspector.getByRole("combobox", { name: "Command" })).toBeVisible();
    await expect(inspector.getByRole("button", { name: /Settings/ })).toHaveCount(0);
    await expect(inspector).toMatchAriaSnapshot({ name: "f20-picker-links-hidden.aria.yml" });
    await expectLook(page, inspector, `f20-picker-links-hidden-${width}-${theme}.png`);
    await expectNoSideScroll(page);
    expect(errors).toEqual([]);
  });
}

test("F20 picker retains source conflict after the Teams detour", async ({ page }) => {
  const { panel } = await boardPicker(page);
  await panel.getByLabel("Name", { exact: true }).fill("unsaved role");
  await panel.getByRole("link", { name: "Manage in Settings →" }).click();
  await page.evaluate(() => {
    const fixture = (window as unknown as { __boardFixture: { changeTeam(file: string): void } }).__boardFixture;
    fixture.changeTeam(".conductor/teams/plan-build.team.json");
  });
  await page.getByRole("button", { name: "Back to Teams" }).click();
  await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("unsaved role");
  await expect(page.getByText(/This file changed outside/)).toBeVisible();
});

for (const scenario of ["picker-links", "picker-links-team-stage", "picker-last-run-none"] as const)
for (const width of BOARD_WIDTHS) for (const theme of ["dark", "light"] as const) test(`F20 ${scenario} inspector round trip at ${width} ${theme}`, async ({ page }) => {
  const errors = await openBoardPage(page, { scenario, tab: "workstreams", production: true, width, theme });
  const inspector = page.getByRole("complementary", { name: scenario === "picker-links-team-stage" ? "Build" : "Tests pass?" });
  await expect(inspector.getByRole("button", { name: "Manage in Settings →" })).toBeVisible();
  const snapshot = `f20-picker-${scenario}`;
  await expect(inspector).toMatchAriaSnapshot({ name: `${snapshot}.aria.yml` });
  await expectLook(page, inspector, `${snapshot}${width === 1400 && theme === "dark" ? "" : `-${width}-${theme}`}.png`);
  if (scenario === "picker-last-run-none") await expect(inspector).not.toContainText("Last run:");
  else await expect(inspector).toContainText("Last run: passed · exit 0 · 9s");
  const field = inspector.getByLabel(scenario === "picker-links-team-stage" ? "Stage name" : "Name", { exact: true });
  const original = await field.inputValue();
  await field.fill(`${original} draft`);
  await inspector.getByRole("button", { name: "Manage in Settings →" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Discard");
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(field).toHaveValue(`${original} draft`);
  await inspector.getByRole("button", { name: "Manage in Settings →" }).click();
  await dialog.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(page.getByRole("button", { name: "Back to Workstreams" })).toBeVisible();
  await page.getByRole("button", { name: "Back to Workstreams" }).click();
  await expect(field).toHaveValue(original);
  await expect(page.getByRole("button", { name: "Back to Workstreams" })).toHaveCount(0);
  await expectNoSideScroll(page);
  expect(errors).toEqual([]);
});

test("switching to this project asks before discarding another project's team draft", async ({ page }) => {
  await openBoardPage(page, { scenario: "all-projects", tab: "teams", production: true });
  await page.getByRole("combobox", { name: "Project" }).selectOption("api");
  await page.getByRole("button", { name: "+ New team" }).click();
  await page.getByLabel("Team name").fill("Unsaved team");

  await page.getByRole("tab", { name: "This project" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Discard your changes");
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByRole("tab", { name: "All projects" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("combobox", { name: "Project" })).toHaveValue("api");
  await expect(page.getByLabel("Team name")).toHaveValue("Unsaved team");

  await page.getByRole("tab", { name: "This project" }).click();
  await dialog.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("tab", { name: "This project" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "+ New team" })).toBeVisible();
  await expect(page.getByLabel("Team name")).toHaveCount(0);
});

test("a sidebar scope change cannot discard an unsaved team draft without consent", async ({ page }) => {
  await openBoardPage(page, { scenario: "all-projects", tab: "teams", production: true });
  await page.getByRole("combobox", { name: "Project" }).selectOption("api");
  await page.getByRole("button", { name: "+ New team" }).click();
  await page.getByLabel("Team name").fill("Unsaved team");

  const switchSidebarScope = () => page.evaluate(() => (window as unknown as {
    __boardFixture: { setScope(all: boolean): void };
  }).__boardFixture.setScope(false));
  const dialog = page.getByRole("dialog");
  await switchSidebarScope();
  await expect(dialog).toContainText("Discard your changes");
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByRole("tab", { name: "All projects" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("combobox", { name: "Project" })).toHaveValue("api");
  await expect(page.getByLabel("Team name")).toHaveValue("Unsaved team");

  await switchSidebarScope();
  await dialog.getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("tab", { name: "This project" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("button", { name: "+ New team" })).toBeVisible();
  await expect(page.getByLabel("Team name")).toHaveCount(0);
});

test("a blank team is written only on Create and a refusal preserves the draft", async ({ page }) => {
  await page.addInitScript(() => {
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = (name: string, input: unknown) => {
        if (name === "api.capabilityCatalog") return Promise.resolve({ skills: null, mcp: null });
        if (name === "api.boardTeamSave") {
          const state = window as unknown as { __teamWrites?: unknown[] };
          state.__teamWrites ??= [];
          state.__teamWrites.push(input);
          return Promise.resolve({ ok: false, error: "exists" });
        }
        return request(name, input);
      };
    } });
  });
  await openBoardPage(page, { tab: "teams", feature: "teams" });
  await page.getByRole("button", { name: "+ New team" }).click();
  await page.getByLabel("Team name").fill("Review crew");
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByLabel("Goal", { exact: true }).fill("Review changes");
  for (let step = 0; step < 4; step++) await page.getByRole("button", { name: "Next →" }).click();
  await page.getByRole("button", { name: "+ Add candidate" }).click();
  await page.getByRole("dialog", { name: "Edit candidate" }).getByRole("button", { name: "Close" }).click();
  await page.getByRole("button", { name: "Next →" }).click();
  expect(await page.evaluate(() => {
    const state = window as unknown as { __teamWrites?: unknown[] };
    return state.__teamWrites ?? [];
  })).toEqual([]);
  await page.getByRole("button", { name: "Create team" }).click();
  await expect(page.getByRole("alert")).toContainText(/exists/i);
  const writes = await page.evaluate(() => {
    const state = window as unknown as { __teamWrites: { file: string; create: boolean; text: string }[] };
    return state.__teamWrites;
  });
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ file: ".conductor/teams/review-crew.team.json", create: true });
  expect(JSON.parse(writes[0].text)).toMatchObject({ name: "Review crew", goal: "Review changes" });
  await expect(page.getByText("Review changes")).toBeVisible();
});

test("a solo team saves a valid dormant candidate without changing the draft", async ({ page }) => {
  await page.addInitScript(() => {
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = (name: string, input: unknown) => {
        if (name === "api.boardTeamSave") {
          if (!input || typeof input !== "object" || !("text" in input) || typeof input.text !== "string") throw new Error("Missing team text");
          const state = window as unknown as { __soloText: string };
          state.__soloText = input.text;
          return Promise.resolve({ ok: false, error: "exists" });
        }
        return request(name, input);
      };
    } });
  });
  await openBoardPage(page, { tab: "teams", feature: "teams" });
  await page.getByRole("button", { name: "+ New team" }).click();
  await page.getByLabel("Team name").fill("Solo");
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByLabel("Goal", { exact: true }).fill("Work alone.");
  await page.getByRole("button", { name: "Next →" }).click();
  const modes = page.getByRole("radiogroup", { name: "Collaboration mode" });
  await modes.getByRole("radio", { name: /^None/ }).check();
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByRole("button", { name: "Next →" }).click();
  await expect(page.getByText(/The file also keeps one candidate, claude/)).toBeVisible();
  await expect(page.getByText(/None starts no members, so the fixed roles are not used/)).toHaveCount(0);
  await expect(page.locator(".tz-bar-title")).toHaveCSS("font-size", "14px");
  await page.getByRole("button", { name: "Create team" }).click();
  await expect(page.getByRole("alert")).toContainText(/exists/i);
  const text = await page.evaluate(() => {
    const state = window as unknown as { __soloText: string };
    return state.__soloText;
  });
  const parsed = parseTeam(text);
  expect(parsed.ok).toBe(true);
  if (parsed.ok) expect(parsed.team.candidates).toMatchObject([{ name: "claude", agent: "claude" }]);
  await page.getByRole("button", { name: "Collaboration", exact: true }).click();
  await modes.getByRole("radio", { name: /^Auto/ }).check();
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByRole("button", { name: "Next →" }).click();
  await page.getByRole("button", { name: "Next →" }).click();
  await expect(page.getByText("None yet. A team needs at least one role or one candidate.")).toBeVisible();
});

test("creating a team from a preset preserves its edited role dependency", async ({ page }, testInfo) => {
  const root = testInfo.outputPath("project");
  await mkdir(root, { recursive: true });
  const file = ".conductor/teams/preset-with-dependency.team.json";
  const project = { ok: true as const, projectId: "web", root };
  await page.exposeFunction("saveTestTeam", (input: { projectId: string; file: string; text: string; create?: boolean }) => {
    expect(input).toMatchObject({ projectId: "web", file, create: true });
    return saveBoardTeamFile({ project, lockDir: join(root, "locks") }, input);
  });
  await page.addInitScript(() => {
    type Saved = { ok: true; entry: unknown } | { ok: false };
    const host = window as unknown as { failTeamRefresh?: () => void; saveTestTeam(input: unknown): Promise<Saved> };
    let saved: unknown;
    let failed = false;
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = async (name: string, input: unknown) => {
        if (name === "api.boardTeamSave") {
          const result = await host.saveTestTeam(input);
          if (result.ok) saved = result.entry;
          return result;
        }
        if (name === "api.boardTeams" && saved) {
          if (failed) return { files: [saved], usage: {}, presets: [] };
          return new Promise((_resolve, reject) => {
            host.failTeamRefresh = () => { failed = true; reject(new Error("Inventory unavailable")); };
          });
        }
        return request(name, input);
      };
    } });
  });
  await openBoardPage(page, { tab: "teams", feature: "teams" });
  await page.getByRole("button", { name: "Copy to project" }).first().click();
  await expect(page.getByText("New team", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Plan review team/, pressed: true })).toBeVisible();
  await expect(page.getByLabel("Team name")).not.toHaveValue("");
  await expect(page.getByLabel("File name")).not.toHaveValue("");
  await page.getByLabel("File name").fill("preset-with-dependency");
  const next = page.getByRole("button", { name: "Next →" });
  for (let step = 0; step < 4; step++) await next.click();
  await page.getByRole("button", { name: "Edit reviewer" }).click();
  const role = page.getByRole("dialog", { name: "Edit role" });
  await role.getByRole("radiogroup", { name: "Starts when" }).getByRole("button", { name: "After another role" }).click();
  await role.getByRole("button", { name: "planner" }).click();
  await role.getByRole("button", { name: "Apply" }).click();
  while (await next.count()) await next.click();
  await expect(readFile(join(root, file))).rejects.toMatchObject({ code: "ENOENT" });
  await page.getByRole("button", { name: "Create team" }).click();
  const created = page.getByRole("combobox", { name: "Team" });
  await expect(created).toBeVisible();
  await expect(page.getByText("Team not found.")).toHaveCount(0);
  await page.waitForFunction(() => "failTeamRefresh" in window && typeof window.failTeamRefresh === "function");
  await page.evaluate(() => {
    if ("failTeamRefresh" in window && typeof window.failTeamRefresh === "function") window.failTeamRefresh();
  });
  const error = page.getByRole("alert").filter({ hasText: "Inventory unavailable" });
  await expect(error).toBeVisible();
  await expect(created).toBeVisible();
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText("Used by", { exact: true })).toBeVisible();
  await expect(page.getByText("Not used by any stage")).toBeVisible();
  await expect(error).toHaveCount(0);
  await expect.poll(async () => readFile(join(root, file), "utf8").then(JSON.parse, () => null)).toMatchObject({
    version: 2,
    roles: expect.arrayContaining([expect.objectContaining({
      name: "reviewer", start: { kind: "after", roles: ["planner"], result: "done" },
    })]),
  });
});

test("narrow role drawer contains keyboard focus and restores it after discarding edits", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", width: 400, production: true });
  await page.getByRole("button", { name: /plan-build.*Build/ }).click();
  await page.getByRole("button", { name: "Copy as new team" }).click();
  await expect(page.getByRole("button", { name: /Copy of plan-build/, pressed: true })).toBeVisible();
  const next = page.getByRole("button", { name: "Next →" });
  for (let step = 0; step < 4; step++) await next.click();
  const edit = page.getByRole("button", { name: "Edit reviewer" });
  await edit.click();
  const dialog = page.getByRole("dialog", { name: "Edit role" });
  const name = dialog.getByLabel("Name", { exact: true });
  await expect(name).toBeFocused();
  await expectNoSideScroll(page);
  await expectLook(page, dialog, "board-teams-drawer-400.png");
  await page.keyboard.press("Tab");
  await expect(dialog.locator(":focus")).toHaveCount(1);
  await dialog.getByRole("button", { name: "Remove", exact: true }).focus();
  for (let i = 0; i < 2; i++) {
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => document.activeElement === document.body || Boolean(document.activeElement?.closest("dialog[open]")))).toBe(true);
  }
  await name.fill("temporary");
  const agent = dialog.getByRole("combobox", { name: "Agent" });
  await agent.focus();
  await expect(dialog.getByRole("listbox")).toBeVisible();
  await agent.press("Escape");
  await expect(dialog.getByRole("listbox")).toHaveCount(0);
  await expect(agent).toBeFocused();
  const keep = dialog.getByRole("button", { name: "Keep editing" });
  await expect(keep).toHaveCount(0);

  await name.focus();
  await page.keyboard.down("Escape");
  await page.keyboard.down("Escape"); // Key repeat must not dismiss the confirmation.
  await page.keyboard.up("Escape");
  await expect(keep).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(keep).toHaveCount(0);
  await expect(name).toHaveValue("temporary");
  await expect(name).toBeFocused();
  await page.keyboard.press("Escape");
  await dialog.getByRole("button", { name: "Discard draft" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(edit).toBeFocused();
  await expect(page.getByText("temporary", { exact: true })).toHaveCount(0);

  await edit.click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(edit).toBeFocused();
  await expect(next).toBeEnabled();

  await edit.click();
  await dialog.evaluate((node) => (node as HTMLDialogElement).close());
  await expect(page.locator("dialog")).toHaveCount(0);
  await expect(edit).toBeFocused();
  await next.click();
  await expect(page.getByRole("heading", { name: "Candidates", exact: true })).toBeVisible();
});

test("source changes respect draft confirmation and Review can edit individual steps", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  await page.getByRole("button", { name: "+ New team" }).click();
  await expect(page.getByRole("button", { name: /Blank team/, pressed: true })).toBeVisible();
  await page.getByLabel("Team name").fill("My team");
  await page.getByRole("button", { name: /Plan review team/ }).click();
  await page.getByRole("button", { name: "Keep mine" }).click();
  await expect(page.getByLabel("Team name")).toHaveValue("My team");

  const next = page.getByRole("button", { name: "Next →" });
  await next.click();
  await page.getByLabel("Goal", { exact: true }).fill("Original goal");
  await next.click();
  const modes = page.getByRole("radiogroup", { name: "Collaboration mode" });
  await expect(modes).toContainText("members work alone and report only to the lead");
  await modes.getByRole("radio", { name: /^None/ }).check();
  await expect(page.getByText(/Fixed roles and Candidates are skipped in this mode/)).toBeVisible();
  await next.click();
  await next.click();
  await expect(page.getByRole("heading", { name: "Review" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit Fixed roles" })).toHaveCount(0);
  await page.getByRole("button", { name: "Edit Goal" }).click();
  await expect(page.getByRole("heading", { name: "Goal", exact: true })).toBeFocused();
  await page.getByRole("textbox", { name: "Goal", exact: true }).fill("Revised goal");
  await page.getByRole("button", { name: "Review", exact: true }).click();
  await expect(page.getByText("Revised goal", { exact: true })).toBeVisible();
});

test("a new wizard shows no error until the file name is edited or left", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", feature: "teams" });
  await page.getByRole("button", { name: "+ New team" }).click();
  const red = page.locator(".tz-err, .tz-bad");
  const nextStep = page.getByRole("button", { name: "Next →" });
  const fileName = page.getByLabel("File name");
  await expect(red).toHaveCount(0);
  await expect(fileName).not.toHaveAttribute("aria-invalid");
  await expect(fileName).not.toHaveAttribute("aria-describedby");
  await expect(nextStep).toBeDisabled();
  await expect(page.getByText("Saved as .conductor/teams/<name>.team.json")).toBeVisible();
  await fileName.focus();
  await fileName.blur();
  await expect(red).toHaveText(["Pick a file name."]);
  await expect(fileName).toHaveAttribute("aria-invalid", "true");
  await expect(fileName).toHaveAccessibleDescription("Pick a file name.");
  await expect(nextStep).toBeDisabled();
  await fileName.fill("Bad Name");
  await expect(red).toHaveText(["Use lowercase letters, digits and dashes."]);
  await expect(fileName).toHaveAccessibleDescription("Use lowercase letters, digits and dashes.");
  await fileName.fill("good-name");
  await expect(page.locator(".tz-err")).toHaveCount(0);
  await expect(fileName).not.toHaveAttribute("aria-invalid");
  await expect(fileName).not.toHaveAttribute("aria-describedby");
});

test("a team name with no Latin letters explains why Next is disabled, once", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", feature: "teams" });
  await page.getByRole("button", { name: "+ New team" }).click();
  await page.getByLabel("Team name").fill("测试队");
  await expect(page.getByLabel("File name")).toHaveValue("");
  await expect(page.locator(".tz-err, .tz-bad")).toHaveText(["Pick a file name."]);
  await expect(page.getByRole("button", { name: "Next →" })).toBeDisabled();
});

test("the presets heading hint keeps the 11px size", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", feature: "teams" });
  await expect(page.locator(".tm-presets-heading small")).toHaveCSS("font-size", "11px");
});

test("a typed team name that yields a taken file name shows its message at once", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", feature: "teams" });
  await page.getByRole("button", { name: "+ New team" }).click();
  await page.getByLabel("Team name").fill("plan build");
  await expect(page.locator(".tz-err, .tz-bad")).toHaveText(["A team with this name exists."]);
  await expect(page.getByRole("button", { name: "Next →" })).toBeDisabled();
});
