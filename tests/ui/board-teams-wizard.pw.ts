import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { saveBoardTeamFile } from "../../src/worker/team-board-files";
import { openBoardPage } from "./board-harness";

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
  while (await page.getByRole("button", { name: "Next →" }).count()) await page.getByRole("button", { name: "Next →" }).click();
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
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = (name: string, input: unknown) => {
        if (name === "api.capabilityCatalog") return Promise.resolve({ skills: null, mcp: null });
        if (name === "api.boardTeamSave") {
          return (window as unknown as { saveTestTeam(input: unknown): Promise<unknown> }).saveTestTeam(input);
        }
        return request(name, input);
      };
    } });
  });
  await openBoardPage(page, { tab: "teams", feature: "teams" });
  await page.getByRole("button", { name: "Copy to project" }).first().click();
  await expect(page.getByRole("heading", { name: "New team" })).toBeVisible();
  await expect(page.getByLabel("Team name")).not.toHaveValue("");
  await expect(page.getByLabel("File name")).not.toHaveValue("");
  await page.getByLabel("File name").fill("preset-with-dependency");
  const next = page.getByRole("button", { name: "Next →" });
  for (let step = 0; step < 4; step++) await next.click();
  await page.getByText("reviewer", { exact: true }).locator("..").getByRole("button", { name: "Edit" }).click();
  const role = page.getByRole("dialog", { name: "Edit role" });
  await role.getByLabel("Starts when").selectOption("after");
  await role.getByLabel("Wait for role").selectOption("planner");
  await role.getByRole("button", { name: "Apply" }).click();
  while (await next.count()) await next.click();
  await expect(readFile(join(root, file))).rejects.toMatchObject({ code: "ENOENT" });
  await page.getByRole("button", { name: "Create team" }).click();
  await expect.poll(async () => readFile(join(root, file), "utf8").then(JSON.parse, () => null)).toMatchObject({
    version: 2,
    roles: expect.arrayContaining([expect.objectContaining({
      name: "reviewer", start: { kind: "after", roles: ["planner"], result: "done" },
    })]),
  });
});
