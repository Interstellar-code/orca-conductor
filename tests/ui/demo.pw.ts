import { spawn, type ChildProcess } from "node:child_process";
import { expect, test } from "@playwright/test";

let demo: ChildProcess;
let url: string;

test.beforeAll(async () => {
  test.setTimeout(60_000);
  demo = spawn(process.execPath, ["dev/demo.mjs", "--compare", "main", "--skip-build", "--port", "0"], { stdio: ["ignore", "pipe", "inherit"] });
  url = await new Promise<string>((resolve, reject) => {
    let output = "";
    demo.stdout!.on("data", (chunk) => {
      output += chunk;
      const ready = output.match(/demo ready: (\S+)/);
      if (ready) resolve(ready[1]);
    });
    demo.on("exit", (code) => reject(new Error(`The demo stopped with code ${code}.`)));
  });
});
test.afterAll(() => { demo.kill(); });

for (const version of ["New", "Old"]) test(`${version} demo sidebar loads and opens the real board`, async ({ page }) => {
  await page.goto(url);
  await page.getByRole("button", { name: new RegExp(`^${version} code`) }).click();
  const sidebar = page.frameLocator("#sidebar");
  await expect(sidebar.getByText(/factory running/)).toBeVisible();
  await expect(sidebar.getByText("#131 Export to CSV", { exact: true })).toBeVisible();
  await expect(sidebar.getByText(/Could not/i)).toHaveCount(0);
  const workspaces = page.getByRole("navigation", { name: "Workspaces" });
  await expect(workspaces.getByRole("button", { name: "sample-worktree" })).toHaveAttribute("aria-current", "true");
  await sidebar.getByRole("button", { name: "Open Archive", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("The board opened and you were taken to it.");
  await expect(workspaces.getByRole("button", { name: "sample-main" })).toHaveAttribute("aria-current", "true");
  const board = page.frameLocator("#board");
  await expect(board.getByRole("heading", { name: "Software factory", exact: true })).toBeVisible();
  await expect(board.getByRole("button", { name: "Archive", exact: true })).toHaveAttribute("aria-current", /page|true/);
});

for (const entry of ["sidebar", "board", "Runs"]) test(`demo Archive shows the same sample from ${entry}`, async ({ page }) => {
  await page.setViewportSize({ width: 1800, height: 1000 });
  await page.goto(url);
  const sidebar = page.frameLocator("#sidebar");
  const board = page.frameLocator("#board");
  if (entry === "sidebar") {
    await sidebar.getByRole("button", { name: "Open Archive", exact: true }).click();
  } else {
    await sidebar.getByRole("button", { name: "Open factory", exact: true }).click();
    if (entry === "Runs") {
      await board.getByRole("button", { name: "Runs", exact: true }).click();
      await board.locator(".board-runs").getByRole("button", { name: "Archive", exact: true }).click();
    } else {
      await board.getByRole("button", { name: "Archive", exact: true }).click();
    }
  }
  const archive = board.getByRole("region", { name: "Archive", exact: true });
  await expect(archive.getByText("Showing 4 of 4 ended runs")).toBeVisible();
  for (const [title, outcome] of [
    ["Intake through Orca automations", "Done"],
    ["Sidebar navigation loses the selected tab after refresh", "Partly done"],
    ["Reviewer effort not passed to the OMP agent", "Failed"],
    ["One-off cleanup", "Cancelled"],
  ]) {
    await expect(archive.getByRole("button", { name: new RegExp(title) }).first()).toContainText(outcome);
  }
  const note = archive.locator("blockquote");
  await expect(note.locator("strong")).toHaveText("All four tasks merged.");
  await expect(note.getByRole("listitem")).toHaveText([
    "Route queued requests to their workstream.",
    "Skip the sweep while the factory is paused.",
  ]);
  await expect(note).not.toContainText("Intake through Orca automations");
  await expect(archive.getByRole("button", { name: /^Build .* · Done$/ })).toBeVisible();
  await expect(archive.getByRole("button", { name: /^Planning .* · Done$/ })).toHaveAttribute("aria-current", "true");
  await expect(archive.getByRole("button", { name: "Open its live run →" })).toBeVisible();
});

test("opening Activity from the demo board shows the full activity sample", async ({ page }) => {
  await page.goto(url);
  const sidebar = page.frameLocator("#sidebar");
  await sidebar.getByRole("button", { name: "Open factory", exact: true }).click();
  const board = page.frameLocator("#board");
  await board.getByRole("button", { name: "Activity", exact: true }).click();
  const activity = board.getByRole("region", { name: "Activity" });
  await expect(activity.getByText("#1 routed to Development", { exact: true })).toBeVisible();
  await expect(activity.getByText("Factory paused", { exact: true })).toBeVisible();
  await expect(activity.getByText("Build started", { exact: true })).toBeVisible();
  await expect(activity.getByText("GitHub sweep completed", { exact: true })).toBeVisible();
  await expect(activity.getByText("Factory command started", { exact: true })).toBeVisible();
  await expect(activity.getByText("#4 labeled factory", { exact: true })).toBeVisible();
  await expect(activity.getByRole("heading", { name: "Today" })).toBeVisible();
  await expect(activity.getByRole("heading", { name: "Earlier" })).toBeVisible();
  await expect(activity.getByText("All flows (68)", { exact: true })).toBeVisible();
  await activity.getByRole("button", { name: /Pick a run/ }).click();
  const run = activity.getByRole("menuitem", { name: /#52 Dark mode for the settings page/ });
  await expect(run).toBeVisible();
  await run.click();
  await expect(activity.getByRole("button", { name: /#52 Dark mode for the settings page/ })).toBeVisible();
});

test("a settings review reaches the proposing page when another demo page is open", async ({ page, context }) => {
  const other = await context.newPage();
  await other.goto(url);
  await page.goto(url);
  const sidebar = page.frameLocator("#sidebar");
  await sidebar.getByRole("button", { name: "Open factory", exact: true }).click();
  const board = page.frameLocator("#board");
  await board.getByRole("button", { name: "Settings", exact: true }).click();
  await board.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Intake" }).click();
  await board.getByRole("switch", { name: "Manual requests" }).click();
  await board.getByRole("button", { name: "Review changes" }).click();
  const card = sidebar.getByRole("region", { name: "Review settings change" });
  const otherCard = other.frameLocator("#sidebar").getByRole("region", { name: "Review settings change" });
  await expect(card).toBeVisible();
  await expect(otherCard).toBeVisible();
  await card.getByRole("button", { name: "Decline" }).click();
  await expect(board.locator(".bs-bar").getByRole("status")).toHaveText("1 change not saved. You declined in the sidebar. Nothing was saved.");
  await other.close();
});

test("the demo confirms settings in the sidebar and updates the board strip", async ({ page }) => {
  await page.goto(url);
  const sidebar = page.frameLocator("#sidebar");
  await sidebar.getByRole("button", { name: "Open factory", exact: true }).click();
  const board = page.frameLocator("#board");
  const strip = board.locator(".fb-strip");
  await expect(strip).toContainText("Manual");
  await board.getByRole("button", { name: "Settings", exact: true }).click();
  await board.getByRole("navigation", { name: "Settings sections" }).getByRole("button", { name: "Intake" }).click();
  await board.getByRole("switch", { name: "Manual requests" }).click();
  const card = sidebar.getByRole("region", { name: "Review settings change" });
  const review = board.getByRole("button", { name: "Review changes" });
  const status = board.locator(".bs-bar").getByRole("status");
  await review.click();
  await card.getByRole("button", { name: "Decline" }).click();
  await expect(status).toHaveText("1 change not saved. You declined in the sidebar. Nothing was saved.");
  await review.click();
  await expect(card.getByRole("button", { name: "Confirm save" })).toBeVisible();
  await board.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(status).toHaveText("1 change not saved. Review cancelled. Nothing was saved.");
  await expect(card).toHaveCount(0);
  await review.click();
  await card.getByRole("button", { name: "Confirm save" }).click();
  await expect(status).toHaveText("Saved.");
  await board.getByRole("button", { name: "Overview", exact: true }).click();
  await expect(strip).toBeVisible();
  await expect(strip).not.toContainText("Manual");
});
