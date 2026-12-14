import { expect, test, type Page } from "@playwright/test";
import { expectLook, expectNoSideScroll, openSidebar, SIDEBAR_WIDTHS } from "./harness";

const start = (page: Page) => page.getByRole("region", { name: "Start a run" });
const pinned = (page: Page) => page.getByRole("region", { name: "This workspace" });
const problem = "Could not read .conductor/teams/ (ENOTDIR).";
const actions = (page: Page) => page.evaluate(() => {
  if ("__sidebarActions" in window && Array.isArray(window.__sidebarActions)) return window.__sidebarActions;
  throw new Error("Missing sidebar action recorder.");
});
async function snapshot(page: Page, name: string, width: number) {
  await expectNoSideScroll(page);
  const clipped = await start(page).locator(".seg button").evaluateAll((buttons) => buttons.flatMap((button) => {
    const control = button.closest(".seg")!.getBoundingClientRect();
    const text = document.createRange();
    text.selectNodeContents(button);
    const label = text.getBoundingClientRect();
    return label.left < control.left + 2 || label.right > control.right - 2 ? [button.textContent] : [];
  }));
  expect(clipped, "segment labels should fit between the padded control edges").toEqual([]);
  await expect(start(page)).toMatchAriaSnapshot({ name: `runs-start-${name}-${width}.aria.yml` });
  await expectLook(page, start(page), `runs-start-${name}-${width}.png`);
}

for (const width of SIDEBAR_WIDTHS) {
  test(`${width}px Start posts exact inputs and retains the returned lead`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-all", width });
    const request = start(page).getByRole("textbox", { name: "What should the team do?" });
    const team = start(page).getByRole("combobox", { name: "Team" });
    const launch = start(page).getByRole("button", { name: "Start run" });
    await expect(team).toHaveValue("file:.conductor/teams/web.team.json");
    await snapshot(page, "default", width);
    await request.fill("Check keyboard focus");
    await launch.click();
    await expect(request).toHaveValue("");
    await expect(pinned(page)).toContainText("Check keyboard focus");
    expect(await actions(page)).toEqual([{ name: "api.start", input: {
      team: { kind: "file", file: ".conductor/teams/web.team.json", root: "/project/settings" }, request: "Check keyboard focus", workspacePath: "/project/settings",
    } }]);
    await team.selectOption("preset:sidebar-preset");
    await request.fill("Explore the new worktree");
    await start(page).getByRole("tab", { name: "Deleg." }).click();
    await start(page).getByRole("tab", { name: "New worktree" }).click();
    await start(page).getByRole("textbox", { name: "Worktree name" }).fill("keyboard-review");
    await snapshot(page, "preset-worktree", width);
    await launch.click();
    await expect(request).toHaveValue("");
    await expect(pinned(page)).toContainText("Explore the new worktree");
    expect((await actions(page)).at(-1)).toEqual({ name: "api.start", input: {
      team: { kind: "preset", presetId: "sidebar-preset" }, request: "Explore the new worktree", mode: "delegation", projectPath: "/project/settings", newWorkspace: { name: "keyboard-review" },
    } });
    await focus(page, "keyboard-review");
    await expect(pinned(page)).toContainText("Explore the new worktree");
    await focus(page, "feature");
    await expect(pinned(page)).toContainText("Review keyboard navigation");
    await expect(pinned(page)).not.toContainText("Explore the new worktree");
    await expect(page.getByRole("tab", { name: /^Runs/ })).toHaveAttribute("aria-selected", "true");
  });

  test(`${width}px Adopt is inline and posts the chosen loose agent`, async ({ page }) => {
    await openSidebar(page, { scenario: "runs-none", width });
    await start(page).getByRole("button", { name: "Adopt agents" }).click();
    await expect(start(page).getByText("Explore keyboard shortcuts")).toBeVisible();
    await snapshot(page, "adopt", width);
    await start(page).getByRole("button", { name: "Make lead" }).click();
    await expect(pinned(page)).toContainText("Adopted agent");
    expect(await actions(page)).toEqual([{ name: "api.adopt", input: { terminalId: "loose-agent", workspaceId: "main", path: "/project/settings", team: { kind: "file", file: ".conductor/teams/web.team.json", root: "/project/settings" } } }]);
    await openSidebar(page, { scenario: "runs-none", width, params: { agents: "none", teams: "none" } });
    await start(page).getByRole("button", { name: "Adopt agents" }).click();
    await expect(start(page).getByText("No loose agents in this workspace.")).toBeVisible();
    await expect(start(page).getByRole("button", { name: "Start run" })).toBeDisabled();
    await snapshot(page, "no-teams-no-agents", width);
  });

  test(`${width}px Start loading, error and no-workspace states`, async ({ page }) => {
    for (const launch of ["error", "pending"]) {
      await openSidebar(page, { scenario: "runs-none", width, params: { launch } });
      await start(page).getByRole("button", { name: "Start run" }).click();
      if (launch === "error") await expect(start(page).getByRole("alert")).toContainText("Could not launch the team.");
      else await expect(start(page).getByRole("button", { name: "Starting the lead…" })).toBeDisabled();
      await snapshot(page, launch, width);
    }
    await openSidebar(page, { scenario: "runs-no-project", width });
    await expect(start(page).getByText(/focus a workspace/i)).toBeVisible();
    await snapshot(page, "no-workspace", width);
  });
}

test("Start distinguishes a failed first team read from a successful empty inventory", async ({ page }) => {
  await openSidebar(page, { width: 400, params: { teamRead: "error", teams: "none" } });
  const card = start(page);
  await expect(card.getByRole("alert")).toHaveText(`${problem}Retry`);
  await expect(card.getByRole("combobox", { name: "Team" })).toHaveCount(0);
  await expect(card.getByText("This project has no team yet.", { exact: false })).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Start run" })).toBeDisabled();
  await snapshot(page, "team-read-error", 400);
  await setTeamReadError(page, false);
  await card.getByRole("button", { name: "Retry" }).click();
  await expect(card.getByText("This project has no team yet.", { exact: false })).toBeVisible();
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Start run" })).toBeDisabled();
});

test("a failed refresh removes the previous team and stops both start and adopt", async ({ page }) => {
  await openSidebar(page, { params: { teamRead: "ok", teams: "board" } });
  const card = start(page);
  const choice = card.getByRole("combobox", { name: "Team" });
  await expect(choice).toHaveValue("file:.conductor/teams/web.team.json");
  const task = card.getByRole("textbox", { name: "What should the team do?" });
  await task.fill("Preserve my request");
  await card.getByRole("button", { name: "Adopt agents" }).click();
  const launch = card.getByRole("button", { name: "Start run" });
  const adopt = card.getByRole("button", { name: "Make lead" });
  await expect(adopt).toBeEnabled();

  await setTeamReadError(page, true);
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText(problem);
  await expect(choice).toHaveCount(0);
  await expect(launch).toBeDisabled();
  await expect(adopt).toBeDisabled();
  expect(await actions(page)).toEqual([]);

  await setTeamReadError(page, false);
  await card.getByRole("button", { name: "Retry" }).click();
  await expect(choice).toHaveValue("file:.conductor/teams/web.team.json");
  await expect(card.getByRole("alert")).toHaveCount(0);
  await expect(task).toHaveValue("Preserve my request");
  await expect(launch).toBeEnabled();
  await expect(adopt).toBeEnabled();
  await launch.click();
  expect((await actions(page)).at(-1)).toMatchObject({
    name: "api.start", input: { team: { kind: "file", file: ".conductor/teams/web.team.json", root: "/project/settings" } },
  });
});

async function setTeamReadError(page: Page, error: boolean) {
  await page.evaluate((value) => (window as unknown as { __setTeamReadError(value: boolean): void }).__setTeamReadError(value), error);
}

test("unrelated focus while a new-worktree launch is held supersedes its returned pin", async ({ page }) => {
  await openSidebar(page, { scenario: "runs-all", params: { launch: "held" } });
  await start(page).getByRole("textbox", { name: "What should the team do?" }).fill("An older launch");
  await start(page).getByRole("tab", { name: "New worktree" }).click();
  await start(page).getByRole("button", { name: "Start run" }).click();
  await expect(start(page).getByRole("button", { name: "Starting the lead…" })).toBeDisabled();
  await focus(page, "feature");
  await expect(pinned(page)).toContainText("Review keyboard navigation");
  await page.evaluate(() => (window as unknown as { __releaseSidebarLaunch(): void }).__releaseSidebarLaunch());
  await expect.poll(() => page.evaluate(() => {
    const host = window as unknown as { __sidebarLaunchCompleted: boolean };
    return host.__sidebarLaunchCompleted;
  })).toBe(true);
  await expect(pinned(page)).toContainText("Review keyboard navigation");
  await expect(pinned(page)).not.toContainText("An older launch");
});

test("a launch that never registers stops hiding the workspace lead", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => {
    type Orca = { plugin: { request(name: string, input: unknown): Promise<unknown> } };
    let shim: Orca;
    let skipRegistration = true;
    Object.defineProperty(window, "orca", {
      get: () => shim,
      set: (api: Orca) => { shim = { ...api, plugin: { ...api.plugin, request: (name, input) => {
        if (name !== "api.start" || !skipRegistration) return api.plugin.request(name, input);
        skipRegistration = false;
        return Promise.resolve({ terminalId: "unregistered", workspaceId: "main", path: "/project/settings" });
      } } }; },
    });
  });
  await openSidebar(page, { scenario: "runs-all", clock: null });
  await expect(pinned(page)).toContainText("Keyboard shortcuts help");
  await start(page).getByRole("button", { name: "Start run" }).click();
  await expect(pinned(page)).toContainText("Waiting for the new lead");
  await page.clock.runFor(31_000);
  await expect(pinned(page)).toContainText("Keyboard shortcuts help");

  await start(page).getByRole("textbox", { name: "What should the team do?" }).fill("Registered lead");
  await start(page).getByRole("button", { name: "Start run" }).click();
  await expect(pinned(page)).toContainText("Registered lead");
  await page.clock.runFor(31_000);
  await expect(pinned(page)).toContainText("Registered lead");
});

async function focus(page: Page, workspace: string) {
  await page.evaluate((value) => {
    const host = window as unknown as { __setFocus(value: string): void };
    host.__setFocus(value);
  }, workspace);
  await expect(page.locator(".sidebar-project")).toContainText(workspace);
}
