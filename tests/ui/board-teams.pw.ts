import { expect, test, type Page } from "@playwright/test";
import { brokenTeamFile, brokenTeamSource } from "../../dev/board-fixtures";
import { openBoardPage } from "./board-harness";
import { expectLook, expectNoSideScroll } from "./harness";

async function control(page: Page, action: "failTeamOperation" | "restoreTeamUsage") {
  await page.evaluate((action) => {
    const fixture = window as unknown as { __boardFixture: Record<typeof action, () => void> };
    fixture.__boardFixture[action]();
  }, action);
}

for (const scene of ["role-skill-missing", "role-mcp-missing", "role-agent-changed-missing", "role-unknown-scan"] as const) {
  for (const width of [1400, 1100, 800]) for (const theme of ["dark", "light"] as const) {
    test(`${scene} role warning at ${width} ${theme}`, async ({ page }) => {
      const errors = await openBoardPage(page, { tab: "teams", scenario: scene, production: true, width, theme });
      await page.getByRole("button", { name: /plan-build.*Build/ }).click();
      await page.getByRole("button", { name: "Edit team" }).click();
      for (let i = 0; i < 3; i++) await page.getByRole("button", { name: /Next/ }).click();
      if (scene === "role-skill-missing") {
        await page.getByRole("button", { name: "Edit the lead" }).click();
        const lead = page.getByRole("dialog", { name: "Edit lead" });
        await expect(lead).toContainText("The lead uses whatever Claude has installed on this Mac. Stage skills reach it through its brief.");
        await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
        const name = `f19-board-lead-${width}-${theme}`;
        await expect(lead).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
        await expectLook(page, lead, `${name}.png`);
        await page.keyboard.press("Escape");
      }
      await page.getByRole("button", { name: /Next/ }).click();
      await page.getByRole("button", { name: "Edit builder" }).click();
      const panel = page.getByRole("dialog", { name: "Edit role" });
      const field = panel.locator(".tz-field").filter({ has: page.getByRole("switch", { name: scene === "role-mcp-missing" ? "Assign MCP servers" : "Assign skills" }) });
      const warning = field.locator(".tz-hint-warn");
      if (scene === "role-agent-changed-missing") {
        await expect(warning).toHaveCount(0);
        await panel.getByRole("combobox", { name: "Agent" }).fill("claude");
      }
      if (scene === "role-unknown-scan") await expect(panel.locator(".tz-field .tz-hint-warn")).toHaveCount(0);
      else {
        await expect(warning).toContainText(scene === "role-mcp-missing" ? "codegraph is turned off for Claude" : "impeccable is not installed on this Mac");
        await expect(warning).toContainText("runs without it");
      }
      await panel.getByRole("textbox", { name: "Instructions" }).fill("Build the edited change.");
      await expect(panel.getByRole("button", { name: "Apply" })).toBeEnabled();
      await expect(page.locator("body")).not.toContainText(/ubuntu|\bhosts\b|\bjev\b/i, { useInnerText: true });
      await expectNoSideScroll(page);
      const name = `f19-board-${scene}-${width}-${theme}`;
      await expect(panel).toMatchAriaSnapshot({ name: `${name}.aria.yml` });
      await expectLook(page, panel, `${name}.png`);
      await panel.getByRole("button", { name: "Apply" }).click();
      await page.getByRole("button", { name: /Next/ }).click();
      await page.getByRole("button", { name: /Next/ }).click();
      await page.getByRole("button", { name: "Save changes" }).click();
      await expect(page.getByRole("combobox", { name: "Team" })).toBeVisible();
      const saved = await page.evaluate(async () => window.orca.plugin.request("api.boardTeamRead", {
        projectId: "web", file: ".conductor/teams/plan-build.team.json",
      })) as { ok: boolean; text: string };
      expect(saved.ok).toBe(true);
      expect(JSON.parse(saved.text).roles[0]).toMatchObject({
        instructions: "Build the edited change.",
        ...(scene === "role-agent-changed-missing" ? { agent: "claude" } : {}),
        ...(scene === "role-mcp-missing"
          ? { mcp: { mode: "only", names: ["codegraph"] } }
          : { skills: { mode: "only", names: ["impeccable"] } }),
      });
      expect(errors).toEqual([]);
    });
  }
}

test("lists used and unused teams and opens the exact workstream stage", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  const build = page.getByRole("button", { name: /plan-build.*Build/ });
  await expect(build).toContainText("1 stage");
  await expect(build).toContainText("Development › Build");
  await expect(page.getByRole("button", { name: /qa-unused.*QA spare/ })).toContainText("Not used by any stage");
  await expectLook(page, page.locator(".tm-root"), "board-teams-list-1400.png");
  await build.click();
  const detail = page.locator(".tm-page");
  await expect(detail.getByRole("combobox", { name: "Team" })).toContainText("Build");
  await expect(detail).toMatchAriaSnapshot({ name: "board-teams-detail.aria.yml" });
  await expectLook(page, detail, "board-teams-detail-1400.png");
  for (const width of [1100, 800, 400]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoSideScroll(page);
  }
  await expectLook(page, detail, "board-teams-detail-400.png");
  await page.setViewportSize({ width: 1400, height: 900 });
  await detail.getByRole("button", { name: "Development › Build" }).first().click();
  await expect(page.getByRole("complementary", { name: "Build", exact: true })).toBeVisible();
});

test("loading, an initial failure, and a truly empty project show distinct states", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", scenario: "teams-loading", production: true });
  await expect(page.getByRole("status").filter({ hasText: "Loading teams" })).toBeVisible();
  await expect(page.getByText(/No teams in/)).toHaveCount(0);
  await control(page, "failTeamOperation");
  const error = page.getByRole("alert").filter({ hasText: "Could not load teams: Connection lost" });
  await expect(error).toBeVisible();
  await expect(page.getByText(/No teams in/)).toHaveCount(0);
  await error.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByText(/No teams in/)).toBeVisible();
  await expect(page.getByText("No presets available.")).toBeVisible();
  await expect(page.getByRole("button", { name: "+ New team" })).toBeEnabled();
  await expect(error).toHaveCount(0);
});

test("unavailable usage does not imply unused and can recover independently", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", scenario: "teams-usage-unavailable", production: true });
  await expect(page.getByText("Workstream usage is unavailable.")).toBeVisible();
  await expect(page.getByText("unused", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: /plan-build.*Build/ }).click();
  await expect(page.getByRole("heading", { name: "Used by" })).toHaveCount(0);
  await control(page, "restoreTeamUsage");
  await page.getByRole("button", { name: "Retry usage" }).click();
  await expect(page.getByRole("button", { name: "Development › Build" }).first()).toBeVisible();
  await expect(page.getByText("Workstream usage is unavailable.")).toHaveCount(0);
});

test("invalid teams reveal the literal source without opening an editor", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", width: 400, production: true });
  await page.getByRole("button", { name: /broken.*Invalid/ }).click();
  await expect(page.getByRole("heading", { name: "Invalid team file" })).toBeVisible();
  await expect(page.getByText(brokenTeamFile, { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Open team editor" })).toHaveCount(0);
  await page.getByRole("button", { name: "View source" }).click();
  const source = page.getByLabel("Team file source");
  await expect(source).toHaveText(brokenTeamSource);
  await expectNoSideScroll(page);
  await page.getByRole("button", { name: "Hide source" }).click();
  await expect(source).toHaveCount(0);
});

test("a late editor failure does not appear after another project is opened", async ({ page }) => {
  await page.addInitScript(() => {
    let bridge: typeof window.orca;
    Object.defineProperty(window, "orca", { configurable: true, get: () => bridge, set(value) {
      bridge = value;
      const request = value.plugin.request.bind(value.plugin);
      value.plugin.request = (name: string, input: unknown) => name === "api.boardTeamRead"
        ? new Promise((_resolve, reject) => { (window as unknown as { failLateRead(): void }).failLateRead = () => reject(new Error("Editor unavailable")); })
        : request(name, input);
    } });
  });
  await openBoardPage(page, { tab: "teams", scenario: "teams-open-error", production: true });
  await page.getByRole("tab", { name: "All projects" }).click();
  const build = page.getByRole("button", { name: /plan-build.*Build/ });
  await build.click();
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByRole("combobox", { name: "Project" }).selectOption("api");
  await expect(page.getByText(/No teams in/)).toBeVisible();
  await page.getByRole("combobox", { name: "Project" }).selectOption("web");
  await page.evaluate(() => (window as unknown as { failLateRead(): void }).failLateRead());
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByRole("alert").filter({ hasText: "Editor unavailable" })).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Teams", exact: true })).toBeVisible();
});

test("editor failures stay on the original team and project visit", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", scenario: "teams-open-error", production: true });
  await page.getByRole("tab", { name: "All projects" }).click();
  const build = page.getByRole("button", { name: /plan-build.*Build/ });
  await build.click();
  await page.getByRole("button", { name: "Edit team" }).click();
  await expect(page.getByRole("heading", { name: "Edit team" })).toBeVisible();
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("combobox", { name: "Team" })).toBeVisible();
});
