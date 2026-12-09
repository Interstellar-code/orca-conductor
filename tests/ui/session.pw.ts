import { expect, test } from "@playwright/test";
import { expectLook, openSession } from "./harness";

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
