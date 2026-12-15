import { expect, test, type Page } from "@playwright/test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expectLook, expectNoSideScroll } from "./harness";

async function openEditor(page: Page, query = "file=rich") {
  const url = pathToFileURL(resolve("dev/team-harness.html"));
  url.search = query;
  await page.goto(url.href);
  await expect(page.getByRole("textbox", { name: "Name this team" })).toBeVisible();
}

const lastTeam = (page: Page) => page.evaluate(() => {
  if ("__lastTeam" in window && typeof window.__lastTeam === "function") return window.__lastTeam();
  throw new Error("Missing team editor document harness");
});

test("wizard saves an explicit edit without losing unknown fields", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByLabel("Team name").fill("Release crew");
  await expect(page.getByRole("list", { name: "Team setup steps" }).getByRole("button", { name: /Name.*changed/ })).toBeVisible();
  expect(await lastTeam(page)).toBeNull();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => lastTeam(page)).toMatchObject({ name: "Release crew", x_note: "unknown fields are kept" });
  await page.getByRole("button", { name: "Undo", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Name this team" })).toHaveValue("Web app");
  await page.getByRole("button", { name: /^Save the file/ }).click();
  await expect.poll(() => lastTeam(page)).toMatchObject({ name: "Web app", x_note: "unknown fields are kept" });
});

test("the rich team page retains visual coverage", async ({ page }) => {
  await openEditor(page);
  await expect(page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Fixed roles 3" })).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Sections" }).getByRole("button", { name: "Candidates 2" })).toBeVisible();
  await expect(page.getByRole("main")).toMatchAriaSnapshot({ name: "team-editor-rich.aria.yml" });
  await expectLook(page, page.locator(".te-page"), "team-editor-rich.png");
  await page.setViewportSize({ width: 480, height: 900 });
  await expectNoSideScroll(page);
});

test("the empty team page retains visual coverage", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  await openEditor(page, "file=empty");
  await expect(page.getByRole("button", { name: "Edit team" })).toBeEnabled();
  await expect(page.getByRole("heading", { name: "Fixed roles 0" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Candidate pool 0" })).toBeVisible();
  await expect(page.getByRole("main")).toMatchAriaSnapshot({ name: "team-editor-empty.aria.yml" });
  await expectLook(page, page.locator(".te-page"), "team-editor-empty.png");
  await expectNoSideScroll(page);
});

test("the read-only team page retains visual coverage", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  await openEditor(page, "file=rich&ro=1");
  await expect(page.getByText(/Orca opened this file read-only/)).toBeVisible();
  await expect(page.getByRole("banner")).toMatchAriaSnapshot({ name: "team-editor-read-only.aria.yml" });
  await expectLook(page, page.locator(".te-page"), "team-editor-read-only.png");
  await expectNoSideScroll(page);
});

test("a pending save disables edits and navigation", async ({ page }) => {
  await openEditor(page, "file=rich&holdsave=1");
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByLabel("Team name").fill("Release crew");
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByLabel("Goal", { exact: true }).fill("Ship it.");
  await expect(page.getByRole("list", { name: "Team setup steps" }).getByRole("button", { name: /Name.*changed/ })).toBeVisible();
  await page.keyboard.press("Control+s");
  await expect(page.getByLabel("Goal", { exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: /Next/ })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await page.evaluate(() => {
    if ("__finishSave" in window && typeof window.__finishSave === "function") window.__finishSave();
    else throw new Error("Missing held save");
  });
  await expect.poll(() => lastTeam(page)).toMatchObject({ name: "Release crew" });
});

test("candidate guidance and template remain available", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  for (let i = 0; i < 5; i++) await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: "Edit scout" }).click();
  const panel = page.getByRole("dialog", { name: "Edit candidate" });
  await expect(panel.getByText(/Empty:.*from its model/)).toBeVisible();
  await panel.getByRole("button", { name: "Use the template" }).click();
  await expect(panel.getByLabel("When to add it")).toHaveValue(/Good at/);
});

test("wizard discard keeps the document unchanged", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByLabel("Team name").fill("Discard me");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("alert").getByRole("button", { name: "Discard" }).click();
  await expect(page.getByRole("textbox", { name: "Name this team" })).toHaveValue("Web app");
  expect(await lastTeam(page)).toBeNull();
});

test("outside changes cannot be overwritten by a stale wizard", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByLabel("Team name").fill("Local draft");
  await page.evaluate(() => {
    if ("__outside" in window && typeof window.__outside === "function") window.__outside(JSON.stringify({ version: 1, name: "Outside", mode: "none", lead: { agent: "claude" }, roles: [], candidates: [] }));
  });
  await expect(page.getByText(/changed outside/i)).toBeVisible();
  await page.getByRole("button", { name: "Load the new file" }).click();
  await expect(page.getByRole("textbox", { name: "Name this team" })).toHaveValue("Outside");
  expect(await lastTeam(page)).toBeNull();
});

test("validation prevents saving a removed goal", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByLabel("Goal", { exact: true }).fill("");
  await expect(page.getByRole("button", { name: /Next/ })).toBeDisabled();
  await page.keyboard.press("Control+s");
  expect(await lastTeam(page)).toBeNull();
});

test("broken files are not rewritten when opened", async ({ page }) => {
  const url = pathToFileURL(resolve("dev/team-harness.html"));
  url.search = "file=broken";
  await page.goto(url.href);
  await expect(page.getByRole("button", { name: "Edit team" })).toHaveCount(0);
  expect(await lastTeam(page)).toBeNull();
});

test("role panel preserves capabilities and start dependencies in the saved document", async ({ page }) => {
  await openEditor(page, "file=rich&catalogue=mcp");
  await page.getByRole("button", { name: "Edit team" }).click();
  for (let i = 0; i < 4; i++) await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: "Edit frontend" }).click();
  const panel = page.getByRole("dialog", { name: "Edit role" });
  await panel.getByRole("switch", { name: "Assign skills" }).click();
  await panel.getByLabel("Skill name").fill("codegraph");
  await panel.getByRole("button", { name: "Add skill", exact: true }).click();
  await panel.getByRole("switch", { name: "Assign MCP servers" }).click();
  await panel.getByRole("combobox", { name: "+ MCP server", exact: true }).selectOption("codegraph");
  await panel.getByRole("radiogroup", { name: "Starts when" }).getByRole("button", { name: "After another role" }).click();
  await panel.getByRole("button", { name: "backend" }).click();
  await panel.getByRole("button", { name: "Apply" }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: /Next/ }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => lastTeam(page)).toMatchObject({
    version: 2,
    roles: expect.arrayContaining([expect.objectContaining({ name: "frontend", skills: { mode: "add", names: ["codegraph"] }, mcp: { mode: "add", names: ["codegraph"] }, start: { kind: "after", roles: ["backend"], result: "done" } })]),
  });
});

test("a removed role's stale dependency can be cleared", async ({ page }) => {
  await openEditor(page);
  await page.getByRole("button", { name: "Edit team" }).click();
  const next = page.getByRole("button", { name: /Next/ });
  for (let i = 0; i < 4; i++) await next.click();
  await page.getByRole("button", { name: "Edit frontend" }).click();
  const panel = page.getByRole("dialog", { name: "Edit role" });
  await panel.getByRole("button", { name: "After another role" }).click();
  await panel.getByRole("button", { name: "backend", exact: true }).click();
  await panel.getByRole("button", { name: "reviewer", exact: true }).click();
  await panel.getByRole("button", { name: "Apply" }).click();
  await next.click();
  await next.click();
  await page.getByRole("button", { name: /Edit Fixed roles/ }).click();
  await page.getByRole("button", { name: "Edit backend" }).click();
  await panel.getByRole("button", { name: "Remove", exact: true }).click();
  await expect(page.getByText("frontend waits for backend, which is not a role in this team.")).toBeVisible();
  await page.getByRole("button", { name: "Edit frontend" }).click();
  const stale = panel.locator(".tz-chip").filter({ hasText: "backend: not a role" });
  await expect(stale).toBeVisible();
  await stale.getByRole("button", { name: "Remove dependency backend" }).click();
  await expect(stale).toHaveCount(0);
  await expect(panel.getByRole("button", { name: "reviewer", exact: true })).toHaveAttribute("aria-pressed", "true");
  await panel.getByRole("button", { name: "Apply" }).click();
  await next.click();
  await next.click();
  await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
  await expect(page.getByText("frontend waits for backend, which is not a role in this team.")).toHaveCount(0);
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(() => lastTeam(page)).toMatchObject({ roles: expect.arrayContaining([
    expect.objectContaining({ name: "frontend", start: { kind: "after", roles: ["reviewer"], result: "done" } }),
  ]) });
});

test("read-only files cannot open the wizard", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 900 });
  await openEditor(page, "file=rich&ro=1");
  await expect(page.getByRole("button", { name: "Edit team" })).toBeDisabled();
  await expectNoSideScroll(page);
});
