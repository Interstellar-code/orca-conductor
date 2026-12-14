import { expect, test } from "@playwright/test";
import { fixtureTeamFiles, flowFixtures } from "../../dev/board-workstreams-fixtures";
import { openBoardPage } from "./board-harness";

test("explicit workstream targets beat saved selection and open the scoped team file", async ({ page }) => {
  await openBoardPage(page, { scenario: "all-projects", production: true });
  const development = flowFixtures.development;
  const support = flowFixtures.support;
  await page.evaluate(({ development, support, teams }) => {
    const host = window as unknown as {
      orca: { plugin: { request(name: string, input: Record<string, unknown>): Promise<unknown> } };
      __boardFixture: { routeTo(route: Record<string, string>): void };
    };
    const bridge = host.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = (name, input) => {
      if (name === "api.flows") return Promise.resolve({ ok: true, root: "/api", flows: [development, support].map((row) => ({ id: row.id, flow: row.flow, problems: [], stageNumbers: row.stages, path: row.id })), bad: [] });
      if (name === "api.workstreams") return Promise.resolve({ workstreams: [development, support].map((row) => ({ id: row.id, ...row.live })), teams: [] });
      if (name === "api.teamFiles") return Promise.resolve(teams);
      if (name === "api.boardTeams") return Promise.resolve({ files: teams, presets: [], usage: {} });
      return request(name, input);
    };
    host.__boardFixture.routeTo({ tab: "workstreams", projectId: "api", workstream: "support", block: "tri" });
  }, { development, support, teams: fixtureTeamFiles });
  const triage = page.getByRole("complementary", { name: "Triage" });
  await expect(triage).toBeVisible();
  await expect(triage.getByText("Investigate bug")).toBeVisible();
  const canvas = page.getByRole("group", { name: "Workstream flow" });
  const triageNode = canvas.getByRole("button", { name: /Triage/ });
  await expect(triageNode).toContainText(/1 item.*Working/i);
  const showRuns = page.getByRole("checkbox", { name: "Show runs" });
  await showRuns.uncheck();
  await expect(triageNode).not.toContainText(/1 item.*Working/i);
  await showRuns.check();
  await expect(triageNode).toContainText(/1 item.*Working/i);
  await triage.getByRole("button", { name: /close/i }).click();
  await page.evaluate(() => {
    const host = window as unknown as { __boardFixture: { routeTo(route: Record<string, string>): void } };
    host.__boardFixture.routeTo({ tab: "workstreams", projectId: "api", workstream: "development", block: "plan" });
  });
  const panel = page.getByRole("complementary", { name: "Planning" });
  await expect(panel).toBeVisible();
  await panel.getByRole("button", { name: /see this team/i }).click();
  await page.getByRole("dialog").getByRole("button", { name: /edit in teams/i }).click();
  await expect(page.getByText(".conductor/teams/plan-review.team.json")).toBeVisible();
  await expect(page.getByRole("button", { name: /open team editor/i })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Project" })).toHaveValue("api");
  await page.getByRole("combobox", { name: "Project" }).selectOption("web");
  await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /open team editor/i })).toHaveCount(0);
});
