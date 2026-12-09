import { expect, test } from "@playwright/test";
import { expectLook, openSession, setFocus } from "./harness";

// Browser checks of the panel's Session tab when no session is open (dev/fake-orca.js ?session=none|all-ended).

test("no sessions at all: the empty state, Start, and no Show ended checkbox", async ({ page }) => {
  await openSession(page, "none");
  await expect(page.getByText("No team session in this workspace yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Start a team session" })).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Show ended" })).toHaveCount(0);
  await expect(page.locator("body")).toMatchAriaSnapshot({ name: "session-none.aria.yml" });
});

test("every session ended: the count and the Show ended checkbox stay reachable", async ({ page }) => {
  await openSession(page, "all-ended");
  await expect(page.getByText("No open team session. 2 ended.")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: "Show ended" })).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Start a team session" })).toBeVisible();
  await expect(page.locator("body")).toMatchAriaSnapshot({ name: "session-all-ended.aria.yml" });
  await expectLook(page, page.locator("body"), "session-all-ended.png");
});

test("ticking Show ended opens an ended session from another workspace", async ({ page }) => {
  await openSession(page, "all-ended");
  await page.getByRole("checkbox", { name: "Show ended" }).check();
  await expect(page.getByText("No open team session")).toHaveCount(0);
  await expect(page.getByRole("combobox")).toContainText("Login team");
  await expect(page.getByRole("combobox")).toContainText("Export team");
  await expect(page.locator(".card .h3")).toHaveText("Login team");
  await expect(page.locator(".card")).toContainText("Lead · claude · inline");
  await expect(page.getByRole("checkbox", { name: "Show ended" })).toBeChecked();
  await page.getByRole("checkbox", { name: "Show ended" }).uncheck();
  await expect(page.getByText("No open team session. 2 ended.")).toBeVisible();
});

test("an ended session picked from the list goes away again when Show ended is unticked", async ({ page }) => {
  await openSession(page, "all-ended");
  await page.getByRole("checkbox", { name: "Show ended" }).check();
  await page.getByRole("combobox").selectOption("ended-lead-2");
  await expect(page.locator(".card .h3")).toHaveText("Export team");
  await page.getByRole("checkbox", { name: "Show ended" }).uncheck();
  await expect(page.getByText("No open team session. 2 ended.")).toBeVisible();
  await expect(page.locator(".card .h3")).toHaveCount(0);
  await expect(page.getByRole("combobox")).toHaveCount(0);
});

test("Session scopes worktrees to the focused project and clears stale selections", async ({ page }) => {
  await openSession(page, "scope");
  const picker = page.getByRole("combobox");
  await expect(picker).toContainText("Main team");
  await expect(picker).toContainText("Worktree team");
  await expect(picker).not.toContainText("Other team");
  await expect(page.locator(".card .h3")).toHaveText("Main team");
  await expect(page.locator("body")).toMatchAriaSnapshot({ name: "session-project-scope.aria.yml" });
  await expectLook(page, page.locator("body"), "session-project-scope.png");
  await setFocus(page, "feature");
  await expect(page.locator(".card .h3")).toHaveText("Worktree team");
  await picker.selectOption("lead-1");
  await setFocus(page, "other");
  await expect(page.locator(".card .h3")).toHaveText("Other team");
  await setFocus(page, "main");
  await expect(page.locator(".card .h3")).toHaveText("Main team");
  await setFocus(page, "none");
  await expect(page.getByText("No project is focused. Focus a project or select All projects.")).toBeVisible();
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(picker).toContainText("Other team");
  await expect(page.locator("body")).toMatchAriaSnapshot({ name: "session-all-projects.aria.yml" });
  await expectLook(page, page.locator("body"), "session-all-projects.png");
  await page.getByRole("tab", { name: "History" }).click();
  await expect(page.getByRole("checkbox", { name: "All projects" })).toBeChecked();
  await expect(page.getByRole("button", { name: /^(Done|Partly done|Cancelled|Failed|Unknown) / })).toHaveCount(3);
});

test("a sibling worktree session opens Session on first load", async ({ page }) => {
  await openSession(page, "sibling", false);
  await expect(page.getByRole("tab", { name: "Session" })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".card .h3")).toHaveText("Worktree team");
});

test("foreign selections clear on same-project focus moves and when narrowing scope", async ({ page }) => {
  await openSession(page, "scope");
  const picker = page.getByRole("combobox");
  const toggle = page.getByRole("checkbox", { name: "All projects" });
  await toggle.check();
  await picker.selectOption("lead-3");
  await setFocus(page, "feature");
  await expect(page.locator(".card .h3")).toHaveText("Worktree team");
  await picker.selectOption("lead-3");
  await toggle.uncheck();
  await expect(page.locator(".card .h3")).toHaveText("Worktree team");
  await toggle.check();
  await expect(page.locator(".card .h3")).toHaveText("Worktree team");
});

test("All projects persists across panel reloads and remains shared by both tabs", async ({ page }) => {
  await openSession(page, "scope");
  const toggle = page.getByRole("checkbox", { name: "All projects" });
  await expect(toggle).not.toBeChecked();
  await toggle.check();
  await expect(toggle).toBeChecked();
  await page.reload();
  await expect(toggle).toBeChecked();
  await expect(page.getByRole("combobox")).toContainText("Other team");
  await expect(page.getByRole("combobox")).toContainText("Other · Other team");
  await expect(page.getByRole("combobox")).toContainText("Settings · Main team");
  await page.getByRole("tab", { name: "History" }).click();
  await expect(toggle).toBeChecked();
  await toggle.uncheck();
  await expect(toggle).not.toBeChecked();
  await page.reload();
  await expect(toggle).not.toBeChecked();
  await expect(page.getByRole("combobox")).not.toContainText("Other team");
  await expect(page.getByRole("combobox")).not.toContainText("Settings · ");
});

test("no focused project is distinct from an empty global Session", async ({ page }) => {
  await openSession(page, "none");
  await setFocus(page, "none");
  await expect(page.getByText("No project is focused. Focus a project or select All projects.")).toBeVisible();
  await expect(page.locator("body")).toMatchAriaSnapshot({ name: "session-no-focused-project.aria.yml" });
  await expectLook(page, page.locator("body"), "session-no-focused-project.png");
  await page.getByRole("checkbox", { name: "All projects" }).check();
  await expect(page.getByText("No team session in this workspace yet.")).toBeVisible();
});
