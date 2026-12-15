import { expect, test } from "@playwright/test";
import { parseTeam } from "../../src/shared/team";
import { openBoardPage } from "./board-harness";

const buildFile = ".conductor/teams/plan-build.team.json";
const spareFile = ".conductor/teams/qa-unused.team.json";

test("a saved preset deletes with a confirmation and shows a failure", async ({ page }) => {
  await page.addInitScript(() => {
    const calls: unknown[] = [];
    (window as unknown as { __presetCalls: unknown[] }).__presetCalls = calls;
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = (name: string, input: unknown) => {
        if (name === "api.deletePreset") {
          calls.push(input);
          return calls.length === 1 ? Promise.resolve({ ok: false }) : request(name, input);
        }
        return request(name, input);
      };
    } });
  });
  await openBoardPage(page, { tab: "teams", production: true, params: { preset: "saved" } });
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(1);
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("button", { name: "Confirm delete" }).click();
  await expect(page.getByRole("alert")).toContainText("Could not delete the preset.");
  await page.getByRole("button", { name: "Confirm delete" }).click();
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.getByText("Saved preset", { exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __presetCalls: unknown[] }).__presetCalls)).toEqual([{ id: "saved-preset" }, { id: "saved-preset" }]);
});

test("preset, delete and start failures remain visible without reporting success", async ({ page }) => {
  await page.addInitScript(() => {
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = (name: string, input: unknown) => {
        if (name === "api.savePreset") return Promise.resolve({ ok: false, errors: ["Preset refused"] });
        if (name === "api.boardTeamDelete") return Promise.resolve({ ok: false, error: "team-in-use" });
        if (name === "api.start") return Promise.reject(new Error("Launch refused"));
        return request(name, input);
      };
    } });
  });
  await openBoardPage(page, { tab: "teams", production: true });
  await page.getByRole("button", { name: /plan-build.*Build/ }).click();
  await page.getByRole("button", { name: "Save as preset" }).click();
  await page.getByLabel("Preset name").fill("Unique preset");
  await page.getByRole("button", { name: "Save preset" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Preset refused" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("combobox", { name: "Team" }).selectOption(spareFile);
  await page.getByRole("button", { name: "Delete team" }).click();
  await page.getByRole("alert").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Delete is off: a stage uses this team." })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Team" })).toBeVisible();
  await page.getByRole("combobox", { name: "Team" }).selectOption(buildFile);
  await page.getByRole("button", { name: "Start a session" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByPlaceholder("What should the team do?").fill("Check the change");
  await dialog.getByRole("button", { name: "Start", exact: true }).click();
  await expect(dialog).toContainText("Launch refused");
  await expect(page.getByText("Session started with Build.")).toHaveCount(0);
});

test("Save as preset names the preset, refuses a name another preset has, and reports the save", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  await page.getByRole("button", { name: /plan-build.*Build/ }).click();
  await page.getByRole("button", { name: "Save as preset" }).click();
  const name = page.getByLabel("Preset name");
  await expect(name).toHaveValue("Build");
  await name.fill("plan review TEAM");
  await page.getByRole("button", { name: "Save preset" }).click();
  await expect(page.getByRole("alert")).toHaveText("A preset with this name exists.");
  expect(await page.evaluate(() => (window as unknown as { __boardRequests: { name: string }[] }).__boardRequests.filter(({ name }) => name === "api.savePreset"))).toEqual([]);

  await name.fill("Build review");
  await page.getByRole("button", { name: "Save preset" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved preset" })).toContainText("Saved preset “Build review” · it shows under Presets in every project");
  const sent = await page.evaluate(() => (window as unknown as { __boardRequests: { name: string; input: { preset: { team: { name: string; preset?: unknown } } } }[] }).__boardRequests.filter(({ name }) => name === "api.savePreset"));
  expect(sent).toHaveLength(1);
  expect(sent[0]!.input.preset.team).toMatchObject({ name: "Build review" });
  expect(sent[0]!.input.preset.team.preset).toBeUndefined();
});

test("Delete confirms, reports the deleted file, and stays off while a stage uses the team", async ({ page }) => {
  await page.addInitScript(() => {
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = (name: string, input: unknown) => name === "api.boardTeamDelete"
        ? new Promise((resolve, reject) => { (window as unknown as { releaseDelete(): void }).releaseDelete = () => { void request(name, input).then(resolve, reject); }; })
        : request(name, input);
    } });
  });
  await openBoardPage(page, { tab: "teams", production: true });
  await page.getByRole("button", { name: /plan-build.*Build/ }).click();
  const used = page.getByRole("button", { name: "Delete team" });
  await expect(used).toBeDisabled();
  await expect(page.getByText("Delete is off: a stage uses this team. Pick another team for")).toBeVisible();

  await page.getByRole("button", { name: "← Teams" }).click();
  await page.getByRole("button", { name: /qa-unused.*QA spare/ }).click();
  await page.getByRole("button", { name: "Delete team" }).click();
  await expect(page.getByRole("alert")).toContainText(`Delete ${spareFile}?`);
  await expect(page.getByRole("button", { name: "Keep it" })).toBeFocused();
  await page.getByRole("button", { name: "Keep it" }).click();
  await expect(page.getByRole("button", { name: "Delete team" })).toBeFocused();
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __boardRequests: { name: string }[] }).__boardRequests.filter(({ name }) => name === "api.boardTeamDelete"))).toEqual([]);

  await page.getByRole("button", { name: "Delete team" }).click();
  await page.getByRole("alert").getByRole("button", { name: "Delete" }).dblclick({ force: true });
  await page.evaluate(() => (window as unknown as { releaseDelete(): void }).releaseDelete());
  await expect(page.getByRole("status").filter({ hasText: "Deleted the team file" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "+ New team" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeFocused();
  await expect(page.getByRole("button", { name: /qa-unused.*QA spare/ })).toHaveCount(0);
  const calls = await page.evaluate(() => (window as unknown as { __boardRequests: { name: string; input: { file: string; baseDigest: string } }[] }).__boardRequests.filter(({ name }) => name === "api.boardTeamDelete"));
  expect(calls).toMatchObject([{ input: { file: spareFile, baseDigest: "fixture" } }]);
});

test("a stale delete refuses, refreshes the shown digest, then deletes after confirmation", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  await page.getByRole("button", { name: /qa-unused.*QA spare/ }).click();
  await page.getByRole("button", { name: "Delete team" }).click();
  await page.evaluate((file) => (window as unknown as { __boardFixture: { changeTeam(file: string): void } }).__boardFixture.changeTeam(file), spareFile);
  await page.getByRole("alert").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The team file changed" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Team" })).toBeVisible();
  await page.getByRole("button", { name: "Delete team" }).click();
  await page.getByRole("alert").getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Deleted the team file" })).toBeVisible();
  const calls = await page.evaluate(() => (window as unknown as { __boardRequests: { name: string; input: { baseDigest: string } }[] }).__boardRequests.filter(({ name }) => name === "api.boardTeamDelete"));
  expect(calls.map(({ input }) => input.baseDigest)).toEqual(["fixture", "changed-digest"]);
});

test("an outside change keeps the draft and Overwrite saves it", async ({ page }) => {
  await page.addInitScript(() => {
    let bridge: typeof window.orca;
    let attempts = 0;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = (name: string, input: unknown) => name === "api.boardTeamSave" && (input as { baseDigest?: string }).baseDigest === "a".repeat(64)
        ? new Promise((resolve, reject) => { attempts += 1; (window as unknown as { overwriteAttempts: number }).overwriteAttempts = attempts; (window as unknown as { releaseOverwrite(): void }).releaseOverwrite = () => { void request(name, input).then(resolve, reject); }; })
        : request(name, input);
    } });
  });
  await openBoardPage(page, { tab: "teams", scenario: "teams-changed-outside", production: true });
  await page.getByRole("button", { name: /plan-build.*Build/ }).click();
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByLabel("Team name").fill("Build revised");
  await page.getByRole("button", { name: /Review$/ }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  const bar = page.getByRole("alert").filter({ hasText: "This file changed outside the editor" });
  await expect(bar).toBeVisible();
  await expect(bar.getByRole("button", { name: "Load the new file" })).toBeVisible();
  await page.getByRole("button", { name: /Name$/ }).click();
  await page.getByLabel("Team name").fill("Later edit");
  await bar.getByRole("button", { name: "Overwrite" }).dblclick({ force: true });
  await expect(bar.getByRole("button", { name: "Overwrite" })).toBeDisabled();
  expect(await page.evaluate(() => (window as unknown as { overwriteAttempts: number }).overwriteAttempts)).toBe(1);
  await page.evaluate(() => (window as unknown as { releaseOverwrite(): void }).releaseOverwrite());
  await expect(page.getByRole("status").filter({ hasText: "runs already going keep the old team" })).toHaveCount(1);
  const saves = await page.evaluate(() => (window as unknown as { __boardRequests: { name: string; input: { file: string; baseDigest?: string } }[] }).__boardRequests.filter(({ name }) => name === "api.boardTeamSave"));
  expect(saves).toHaveLength(2);
  expect(saves).toMatchObject([{ input: { file: buildFile } }, { input: { file: buildFile, baseDigest: "a".repeat(64) } }]);
  await expect(page.getByText("Later edit", { exact: true })).toBeVisible();
  await page.evaluate((file) => (window as unknown as { __boardFixture: { changeTeam(file: string): void } }).__boardFixture.changeTeam(file), buildFile);
  await expect(page.getByText("Changed outside.", { exact: true })).toBeVisible();
});

for (const destination of ["tab", "project"] as const) {
  test(`a changed saved edit asks before leaving by ${destination}`, async ({ page }) => {
    await openBoardPage(page, { tab: "teams", scenario: "all-projects", production: true });
    await page.getByRole("button", { name: /plan-build.*Build/ }).click();
    await page.getByRole("button", { name: "Edit team" }).click();
    await page.getByLabel("Team name").fill("Changed build");
    if (destination === "tab") await page.getByRole("button", { name: "Runs", exact: true }).click();
    else await page.getByRole("combobox", { name: "Project" }).selectOption("api");
    const confirm = page.getByRole("dialog").filter({ hasText: "Discard your changes to this team?" });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Keep editing" }).click();
    await expect(page.getByLabel("Team name")).toHaveValue("Changed build");
    if (destination === "tab") await page.getByRole("button", { name: "Runs", exact: true }).click();
    else await page.getByRole("combobox", { name: "Project" }).selectOption("api");
    await confirm.getByRole("button", { name: "Discard" }).click();
    if (destination === "project") await expect(page.getByText(/No teams in/)).toBeVisible();
    else await expect(page.getByRole("region", { name: "Run report" })).toBeVisible();
  });
}

test("loading a conflicting file asks before discarding and resets the draft", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", scenario: "teams-changed-outside", production: true });
  await page.getByRole("button", { name: /plan-build.*Build/ }).click();
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByLabel("Team name").fill("Unsaved change");
  await page.getByRole("button", { name: /Review$/ }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("alert").filter({ hasText: "This file changed outside" }).getByRole("button", { name: "Load the new file" }).click();
  const confirm = page.getByRole("alert").filter({ hasText: "Discard your changes and load the new file?" });
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "Load the new file" }).click();
  await expect(page.getByLabel("Team name")).toHaveValue("Build");
  await expect(page.getByText("No changes", { exact: true })).toBeVisible();
});

test("Start a session offers only a worktree of the board's project and links the session", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", scenario: "teams-start", production: true, params: { focus: "api" } });
  await page.getByRole("button", { name: /plan-build.*Build/ }).click();
  await page.getByRole("button", { name: "Start a session" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Where the lead runs");
  await expect(dialog.getByRole("button", { name: /This workspace/ })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: /New worktree/ })).toHaveAttribute("aria-pressed", "true");
  await dialog.getByPlaceholder("What should the team do?").fill("Update the docs");
  await dialog.getByRole("button", { name: "Start", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("status").filter({ hasText: "Session started with Build." })).toBeVisible();
  const starts = await page.evaluate(() => (window as unknown as { __boardRequests: { name: string; input: unknown }[] }).__boardRequests.filter(({ name }) => name === "api.start"));
  expect(starts).toMatchObject([{ input: { projectPath: "/checkouts/web", request: "Update the docs", newWorkspace: { name: "update-the-docs" } } }]);
  expect((starts[0]!.input as { workspacePath?: string }).workspacePath).toBeUndefined();
  await page.getByRole("button", { name: "Open session →" }).click();
  await expect(page.getByRole("region", { name: "Run report" })).toContainText("Waiting for the run to start.");
});

test("edit mode saves a None-mode team without members on Control+S and keeps the kept candidate in the file only", async ({ page }) => {
  const solo = { version: 1, name: "Solo", goal: "Work alone.", mode: "none",
    lead: { agent: "claude", model: "claude-opus-5-5", effort: "high", surface: "chat" }, roles: [], candidates: [] };
  await page.addInitScript((initial: unknown) => {
    const file = ".conductor/teams/solo.team.json";
    let text = JSON.stringify(initial);
    let current = initial;
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = async (name: string, input: unknown) => {
        if (name === "api.boardTeams") return { files: [{ file, title: "Solo", team: current, errors: [] }], usage: {}, presets: [] };
        if (name === "api.boardTeamRead") return { ok: true, text, digest: "fixture" };
        if (name === "api.boardTeamSave") {
          const body = input as { text: string };
          (window as unknown as { __soloText: string }).__soloText = body.text;
          text = body.text;
          current = JSON.parse(body.text);
          return { ok: true, file, digest: "fixture", entry: { file, title: current && (current as { name: string }).name, team: current, errors: [] } };
        }
        return request(name, input);
      };
    } });
  }, solo);
  await openBoardPage(page, { tab: "teams", production: true });
  await page.getByRole("button", { name: /solo.*Solo/ }).click();
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByRole("button", { name: /Goal$/ }).click();
  await page.getByLabel("Goal", { exact: true }).fill("Work alone on documentation.");
  await page.getByRole("button", { name: /Review$/ }).click();
  await expect(page.getByText(/The file also keeps one candidate, opus-5-5/)).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status").filter({ hasText: "runs already going keep the old team" })).toBeVisible();
  const text = await page.evaluate(() => (window as unknown as { __soloText?: string }).__soloText ?? "");
  const parsed = parseTeam(text);
  expect(parsed.ok).toBe(true);
  if (parsed.ok) expect(parsed.team).toMatchObject({ mode: "none", roles: [], candidates: [{ name: "opus-5-5", agent: "claude", model: "claude-opus-5-5", effort: "high" }] });
});
