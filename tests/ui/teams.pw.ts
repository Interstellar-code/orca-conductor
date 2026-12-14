import { expect, test, type Page } from "@playwright/test";
import { expectLook, expectNoSideScroll, openSidebar, setFocus } from "./harness";

const teams = (page: Page) => page.getByRole("region", { name: "Teams", exact: true });

for (const scene of ["board", "none"] as const) {
  test(`Teams sidebar: ${scene}`, async ({ page }) => {
    await openSidebar(page, { tab: "Teams", width: 400, params: { teams: scene } });
    const panel = teams(page);
    if (scene === "board") {
      await expect(panel.getByRole("button", { name: /web\.team\.json/ })).toBeVisible();
      await expect(panel.getByText("Workspace preset")).toBeVisible();
    } else {
      await expect(panel.getByText("No team files yet.")).toBeVisible();
      await expect(panel.getByText(/No presets yet/)).toBeVisible();
    }
    await expectNoSideScroll(page);
    await expect(panel).toMatchAriaSnapshot({ name: `teams-${scene}.aria.yml` });
    await expectLook(page, panel, `teams-${scene}.png`);
  });
}

test("Teams shows and opens files from the focused checkout, not the project root", async ({ page }) => {
  await openSidebar(page, { tab: "Teams", params: { teams: "board" } });
  const panel = teams(page);
  const mainTeam = panel.getByRole("button", { name: /web\.team\.json/ });
  await expect(mainTeam).toBeVisible();
  await setFocus(page, "feature");
  const checks = panel.getByRole("button", { name: /checks\.team\.json/ });
  await expect(mainTeam).toHaveCount(0);
  await expect(checks).toContainText("Invalid JSON in checks.team.json");
  await checks.click();
  await expect.poll(() => page.evaluate(() => "__teamOpens" in window ? window.__teamOpens : null)).toEqual([
    { root: "/project/feature", file: ".conductor/teams/checks.team.json" },
  ]);
  await setFocus(page, "none");
  await expect(panel.getByText("Open a workspace of a project to see its teams.")).toBeVisible();
  await expect(checks).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "Create", exact: true })).toHaveCount(0);
  await expect(panel.getByText("Workspace preset")).toBeVisible();
});

test("Teams shows a planner focus failure and clears it on a successful retry", async ({ page }) => {
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await openSidebar(page, { tab: "Teams", params: { teams: "planner-focus" } });
  const panel = teams(page);
  const focus = panel.getByRole("button", { name: "Show terminal" });
  await focus.click();
  const notice = panel.getByRole("alert");
  await expect(notice).toHaveText("Could not show the planner terminal: Terminal unavailable.");
  await expectLook(page, notice, "teams-planner-focus-error.png");
  await expect(notice).toMatchAriaSnapshot({ name: "teams-planner-focus-error.aria.yml" });
  await focus.click();
  await expect(notice).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => "__focused" in window ? window.__focused : null)).toEqual(["team-planner"]);
  expect(pageErrors).toEqual([]);
});

test("Teams shows a scoped read failure without hiding presets or calling it empty", async ({ page }) => {
  await openSidebar(page, { tab: "Teams", width: 400, params: { teams: "board", teamRead: "error" } });
  const panel = teams(page);
  await expect(panel.getByRole("alert")).toContainText("Could not read .conductor/teams/ (ENOTDIR).");
  await expect(panel.getByText("No team files yet.")).toHaveCount(0);
  await expect(panel.getByText("Workspace preset")).toBeVisible();
  await expectNoSideScroll(page);
  await expect(panel).toMatchAriaSnapshot({ name: "teams-read-error.aria.yml" });
  await expectLook(page, panel, "teams-read-error.png");
  await setFocus(page, "feature");
  await expect(panel.getByRole("button", { name: /checks\.team\.json/ })).toBeVisible();
  await expect(panel.getByRole("alert")).toHaveCount(0);
});

test("Teams shows saved preset edits when returning from the editor", async ({ page }) => {
  await openSidebar(page, { tab: "Teams", params: { teams: "board" } });
  await teams(page).getByRole("button", { name: "Edit", exact: true }).click();
  const name = page.getByRole("textbox", { name: "Name this team" });
  await expect(name).toHaveValue("Workspace preset");
  await name.fill("Review crew");
  await page.getByRole("button", { name: /^Save the preset/ }).click();
  await expect(page.getByText("Preset saved.")).toBeVisible();
  await page.getByRole("button", { name: "Back to teams" }).click();
  await expect(teams(page).getByText("Review crew")).toBeVisible();
  await expect(teams(page).getByText("Workspace preset")).toHaveCount(0);
});
