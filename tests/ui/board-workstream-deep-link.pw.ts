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
  await expect.poll(() => canvas.evaluate((svg) => {
    const view = (svg as unknown as SVGSVGElement).viewBox.baseVal;
    const node = svg.querySelector<SVGGraphicsElement>('[aria-label*="Triage"] rect')!.getBBox();
    return Math.abs(view.x + view.width / 2 - node.x - node.width / 2) < 1;
  })).toBe(true);
  await page.getByRole("button", { name: "Fit", exact: true }).click();
  await expect.poll(() => canvas.evaluate((svg) => {
    const view = (svg as unknown as SVGSVGElement).viewBox.baseVal;
    const node = svg.querySelector<SVGGraphicsElement>('[aria-label*="Triage"] rect')!.getBBox();
    return Math.abs(view.x + view.width / 2 - node.x - node.width / 2) > 1;
  })).toBe(true);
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

test("switching to a workstream with identical bounds resets the camera", async ({ page }) => {
  await openBoardPage(page, { scenario: "all-projects", production: true, width: 800 });
  await page.evaluate((development) => {
    const host = window as unknown as {
      orca: { plugin: { request(name: string, input: Record<string, unknown>): Promise<unknown> } };
      __boardFixture: { routeTo(route: Record<string, string>): void };
    };
    const bridge = host.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = (name, input) => {
      if (name === "api.flows") return Promise.resolve({ ok: true, root: "/api", bad: [], flows: [
        { id: development.id, flow: development.flow, problems: [], stageNumbers: development.stages, path: development.id },
        { id: "mirror", flow: { ...development.flow, name: "Mirror" }, problems: [], stageNumbers: development.stages, path: "mirror" },
      ] });
      if (name === "api.workstreams") return Promise.resolve({ workstreams: [], teams: [] });
      return request(name, input);
    };
    host.__boardFixture.routeTo({ tab: "workstreams", projectId: "api", workstream: "development" });
  }, flowFixtures.development);
  const canvas = page.getByRole("group", { name: "Workstream flow" });
  const intakeOffset = () => canvas.getByRole("button", { name: "Intake", exact: true }).evaluate((node) =>
    node.getBoundingClientRect().left - node.closest("svg")!.getBoundingClientRect().left);
  const zoom = () => canvas.evaluate((svg: SVGSVGElement) => svg.getScreenCTM()!.a);
  await expect.poll(intakeOffset).toBeCloseTo(12, 0);
  await page.getByRole("button", { name: "Zoom out", exact: true }).click();
  await page.getByRole("button", { name: "Pan right", exact: true }).click();
  await expect.poll(zoom).toBeLessThan(.8);
  await expect.poll(intakeOffset).toBeLessThan(0);
  const mirror = page.getByRole("navigation", { name: "Workstreams" }).getByRole("button", { name: "Mirror", exact: true });
  await mirror.click();
  await expect(mirror).toHaveAttribute("aria-pressed", "true");
  await expect.poll(zoom).toBeCloseTo(.8, 3);
  await expect.poll(intakeOffset).toBeCloseTo(12, 0);
});

test("wheeling over the canvas zooms it instead of scrolling the board", async ({ page }) => {
  await openBoardPage(page, { scenario: "all-projects", production: true });
  const development = flowFixtures.development;
  await page.evaluate((development) => {
    const host = window as unknown as {
      orca: { plugin: { request(name: string, input: Record<string, unknown>): Promise<unknown> } };
      __boardFixture: { routeTo(route: Record<string, string>): void };
    };
    const bridge = host.orca.plugin;
    const request = bridge.request.bind(bridge);
    bridge.request = (name, input) => {
      if (name === "api.flows") return Promise.resolve({ ok: true, root: "/api", flows: [{ id: development.id, flow: development.flow, problems: [], stageNumbers: development.stages, path: development.id }], bad: [] });
      if (name === "api.workstreams") return Promise.resolve({ workstreams: [{ id: development.id, ...development.live }], teams: [] });
      return request(name, input);
    };
    host.__boardFixture.routeTo({ tab: "workstreams", projectId: "api", workstream: "development" });
  }, development);
  const canvas = page.getByRole("group", { name: "Workstream flow" });
  await expect(canvas).toBeVisible();
  await page.evaluate(() => {
    const host = window as unknown as { lastWheel?: boolean };
    document.addEventListener("wheel", (event) => { host.lastWheel = event.defaultPrevented; }, { passive: true });
  });
  const viewWidth = (svg: SVGElement | HTMLElement) => (svg as unknown as SVGSVGElement).viewBox.baseVal.width;
  const before = await canvas.evaluate(viewWidth);
  const box = await canvas.boundingBox();
  await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => canvas.evaluate(viewWidth)).toBeGreaterThan(before);
  expect(await page.evaluate(() => (window as unknown as { lastWheel?: boolean }).lastWheel)).toBe(true);
});
