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

test("lists used and unused teams and opens the exact workstream stage", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", production: true });
  const build = page.getByRole("button", { name: /plan-build.*Build/ });
  await expect(build).toContainText("1 stage");
  await expect(build).toContainText("Development › Build");
  await expect(page.getByRole("button", { name: /qa-unused.*QA spare/ })).toContainText("Not used by any stage");
  await expectLook(page, page.locator(".tm-root"), "board-teams-list-1400.png");
  await build.click();
  const detail = page.locator(".tm-page");
  await expect(detail.getByRole("heading", { name: "Build", exact: true })).toBeVisible();
  await expect(detail).toMatchAriaSnapshot({ name: "board-teams-detail.aria.yml" });
  await expectLook(page, detail, "board-teams-detail-1400.png");
  for (const width of [1100, 800, 400]) {
    await page.setViewportSize({ width, height: 900 });
    await expectNoSideScroll(page);
  }
  await expectLook(page, detail, "board-teams-detail-400.png");
  await page.setViewportSize({ width: 1400, height: 900 });
  await detail.getByRole("button", { name: "Development › Build" }).click();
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
  await expect(page.getByRole("button", { name: "Development › Build" })).toBeVisible();
  await expect(page.getByText("Workstream usage is unavailable.")).toHaveCount(0);
});

test("invalid teams reveal the literal source without opening an editor", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", width: 400, production: true });
  await page.getByRole("button", { name: /broken.*Invalid/ }).click();
  await expect(page.getByRole("heading", { name: "Invalid team file" })).toBeVisible();
  await expect(page.getByText("broken", { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Open team editor" })).toHaveCount(0);
  await page.getByRole("button", { name: "View source" }).click();
  const source = page.getByLabel("Team file source");
  await expect(source).toHaveText(brokenTeamSource);
  await expectNoSideScroll(page);
  await page.getByRole("button", { name: "Hide source" }).click();
  await expect(source).toHaveCount(0);
});

test("editor failures stay on the original team and project visit", async ({ page }) => {
  await openBoardPage(page, { tab: "teams", scenario: "teams-open-error", production: true });
  await page.getByRole("tab", { name: "All projects" }).click();
  const build = page.getByRole("button", { name: /plan-build.*Build/ });
  const open = page.getByRole("button", { name: "Open team editor" });
  await build.click();
  await open.click();
  await control(page, "failTeamOperation");
  const failure = page.getByRole("alert").filter({ hasText: "Editor unavailable" });
  await expect(failure).toBeVisible();
  await open.click();
  await expect(failure).toHaveCount(0);
  const project = page.getByRole("combobox", { name: "Project" });
  await project.selectOption("api");
  await expect(page.getByText(/No teams in/)).toBeVisible();
  await project.selectOption("web");
  await build.click();
  await control(page, "failTeamOperation");
  // Allow the rejected request and the corresponding React render to settle.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(open).toBeVisible();
  await expect(failure).toHaveCount(0);
});
